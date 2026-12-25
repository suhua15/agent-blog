import { callModelWithFailover, type ChannelRetryNotice } from '@/agent/upstream/modelRetry';
import { UpstreamPartialError } from '@/agent/driver/channelRequest';
import { runChannelAttempt } from '@/agent/driver/channelAttempt';
import { toUpstreamInfo } from '@/agent/driver/outcomeCodes';
import {
  buildAssistantCallFailedEvent,
  buildLlmRetryEvent,
  buildLlmRetryStartedEvent,
} from '@/agent/events/sessionEventBuilders';
import { modelOutputText } from '@/agent/loop/modelOutput';
import { createChannelPool, type ChannelPool } from '@/agent/models/channelPool';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import type { LoopMessage, LoopModelCallResult } from '@/agent/loop/agentLoop';
import type { ModelRouteResult } from '@/agent/types';
import type { UpstreamErrorInfo } from '@/agent/upstream/upstreamClassify';
import type { WallClockBudgets } from '@/agent/upstream/requestWallClock';

/**
 * 一次模型调用的**通道编排**：候选枚举（池子）→ 同通道重试 + 跨通道 failover → 成败四态
 *
 * 这里只管**编排与留痕**：候选怎么凑齐与解析在 `models/channelPool`，一次请求怎么打在 `channelAttempt`，
 * 「哪种失败还能再试」在 `modelRetry.ts`（§1.1）—— 重试与换通道的行落在当前步那一批里。
 */
export type ChannelCallOutcome =
  | { kind: 'settled'; result: LoopModelCallResult; channel: ModelRouteResult }
  /** 已经吐过正文之后才失败：内容是用户付过钱的产出，交回调用方归档（见 `UpstreamPartialError`） */
  | { kind: 'partial'; result: LoopModelCallResult; error: unknown; failure: UpstreamErrorInfo }
  | { kind: 'aborted' }
  | { kind: 'failed'; error: unknown; failure: UpstreamErrorInfo };

export interface ChannelCallParams {
  turn: number;
  step: number;
  /** 开轮时定下的那条（钉住的优先）：failover 从它起步 */
  startChannel: ModelRouteResult;
  messages: LoopMessage[];
  toolsEnabled: boolean;
  maxOutputTokens: number;
  signal: AbortSignal;
  wallClock?: Partial<WallClockBudgets>;
  /** 本轮还剩多少墙钟可供重试（毫秒）：只有循环那层认识「一轮」有多长，这里只消费它 */
  remainingWallClockMs: () => number;
  /** 通道池的读取口（缺省按起点那条现建一个）；注入它是为了不碰数据库就能验编排 */
  pool?: ChannelPool;
  /** 重试 / 换通道的留痕（落当前步那一批） */
  onRow: (row: SessionEventInput) => void;
  /** 每次「决定再试」时的一次回调（驱动据此发一句 `status` 帧，解释沉默） */
  onRetryNotice?: (notice: ChannelRetryNotice) => void;
  /** 增量出口：`text` / `reasoning` 两路（驱动都下发，帧带 `channel`） */
  onDelta: (text: string, channel: 'text' | 'reasoning') => void;
}

export async function runChannelCall(params: ChannelCallParams): Promise<ChannelCallOutcome> {
  const pool = params.pool ?? createChannelPool(params.startChannel);
  const trail = createRetryTrail({
    turn: params.turn,
    step: params.step,
    onRow: params.onRow,
    onRetryNotice: params.onRetryNotice,
  });

  const outcome = await callModelWithFailover<LoopModelCallResult>({
    channels: await pool.candidates(),
    signal: params.signal,
    remainingWallClockMs: params.remainingWallClockMs,
    onRetry: trail.noteRetry,
    attempt: async ({ channel, attempt, onOutput }) => {
      trail.noteStart(attempt);
      return runChannelAttempt({
        pool,
        channelId: channel,
        messages: params.messages,
        toolsEnabled: params.toolsEnabled,
        maxOutputTokens: params.maxOutputTokens,
        signal: params.signal,
        wallClock: params.wallClock,
        noteOutput: onOutput,
        onDelta: params.onDelta,
      });
    },
  });

  if (outcome.status === 'aborted') return { kind: 'aborted' };
  if (outcome.status === 'settled') {
    // 引擎只认识通道 id：真正服务的那条要回池子里取三件套（本次调用内必然解析过 ⇒ 命中缓存）
    return { kind: 'settled', result: outcome.value, channel: await pool.resolve(outcome.channel) };
  }

  const partial = outcome.error instanceof UpstreamPartialError ? outcome.error : null;
  // `UpstreamPartialError` 只代表「错误带了一份快照」，快照可能**一个字都没有**（404 / 连接失败）。
  // 只有 reasoning、没有正文时也算空快照：它不是回答，不能让循环 conclude('completed')。
  const hasPartialOutput = partial !== null && hasVisiblePartialOutput(partial.partial);
  if (partial && hasPartialOutput) {
    return {
      kind: 'partial',
      result: partial.partial,
      error: outcome.error,
      failure: partial.upstreamError,
    };
  }
  return {
    kind: 'failed',
    error: outcome.error,
    failure: partial?.upstreamError ?? toUpstreamInfo(outcome.error),
  };
}

/** 失败快照是否包含可交付的产出：正文或工具调用；只有 reasoning 不算 */
export function hasVisiblePartialOutput(result: LoopModelCallResult): boolean {
  return modelOutputText(result.contentBlocks).trim().length > 0 || result.toolCalls.length > 0;
}

/** 重试 / 换通道的留痕：两条行成对 —— 「这次调用失败了」+「决定再试」 */
interface ChannelRetryTrail {
  /** 决定「再试」那一刻（退避开始之前）：记这次尝试的结局与这次决定 */
  noteRetry(notice: ChannelRetryNotice): void;
  /** 整次调用里第 2 次及以后的尝试真的开始那一刻（退避已过；换通道后直接开打也算） */
  noteStart(attempt: number): void;
}

/**
 * 建一份留痕器：坐标固定在**当前步**（重试不占步号 ⇒ 与那一步的行同一批）
 *
 * 两个出口的时序由调用点决定：决定重试时、退避结束真的开打时 —— 于是「用户觉得卡住了」
 * 在轨迹里永远有一条解释（在等退避 / 换了通道 / 已结算），而不是一片沉默。
 */
function createRetryTrail(params: {
  turn: number;
  step: number;
  onRow: (row: SessionEventInput) => void;
  onRetryNotice?: (notice: ChannelRetryNotice) => void;
}): ChannelRetryTrail {
  const { turn, step, onRow } = params;
  /** 整次调用是否已经开打过一次：第一次尝试的「开始」由 `step/start` 代表，不在这里重复记 */
  let attempted = false;
  return {
    noteRetry(notice) {
      onRow(
        buildAssistantCallFailedEvent({
          turn,
          step,
          reason: notice.errorClass,
          retried: true,
          time: Date.now(),
        }),
      );
      onRow(
        buildLlmRetryEvent({
          turn,
          step,
          attempt: notice.attempt,
          // 两维并一句：为什么再试（`retry_same_model` / `switch_model`）+ 失败类别
          reason: `${notice.reason} · ${notice.errorClass}`,
          time: Date.now(),
        }),
      );
      params.onRetryNotice?.(notice);
    },
    noteStart(attempt) {
      if (!attempted) {
        attempted = true;
        return;
      }
      onRow(buildLlmRetryStartedEvent({ turn, step, attempt, time: Date.now() }));
    },
  };
}
