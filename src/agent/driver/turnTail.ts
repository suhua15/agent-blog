import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { writeSessionEvents } from '@/agent/events/writer';
import {
  buildNoticeEvent,
  buildTurnEndEvent,
  formatNoticeText,
  toTurnEndReason,
} from '@/agent/events/sessionEventBuilders';
import {
  releaseTurnReservation,
  releaseTurnReservationQuietly,
  type TurnReservation,
} from '@/agent/quota/quota';
import { releaseSessionTurnQuietly } from '@/agent/turns/turnGate';
import { disableModel } from '@/agent/models/router';
import { calculateModelCostMicro } from '@/agent/upstream/pricing';
import { getPricingTable } from '@/agent/upstream/pricingStore';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import type { StreamUsageAtom } from '@/agent/prompt/prompt';
import type { TurnUsage } from '@/agent/turns/usage';
import type { AgentLoopStopReason } from '@/agent/loop/loopGuards';
import type { UpstreamErrorInfo } from '@/agent/upstream/upstreamClassify';
import type { TurnIo } from '@/agent/types';

export interface CloseTurnTailParams {
  sessionId: string;
  userId: string;
  turn: number;
  /** 会话闸令牌：按值放闸，必须与抢闸那次同一个值 */
  sessionTurnToken: string;
  reservation: TurnReservation;
  /** 循环给出的停因（`'error'` = 循环之外的异常） */
  reason: AgentLoopStopReason | 'error';
  /** 轮级细码（护栏精确原因 / 上游类别 / 额度的两档）；正常收尾给 null */
  errorCode: string | null;
  /** 必须展示给用户的一句话（护栏 / 额度停下时非空）；正常收尾与用户中断给 null */
  stopMessage: string | null;
  /** 这一轮有没有产出过可见正文：没有又失败 ⇒ 走 `error` 帧（界面挂 ⚠️ 提示块） */
  hasAnswer: boolean;
  usage: TurnUsage;
  /** 首 token 延迟（毫秒）；一次都没到过 token 时传端到端耗时 */
  latencyMs: number;
  /** 实际服务这一轮的那条通道（熔断判定用它）；一次都没成功时为 null */
  channel: { id: string; apiModel: string } | null;
  /** 让这一轮走不下去的那个上游错误（熔断与 `error` 帧用它）；正常收尾 null */
  failure: UpstreamErrorInfo | null;
  /** 最后一条助手消息的 ID（`done` 帧把它交给客户端替换占位） */
  lastAssistantMessageId: string | null;
  io: TurnIo;
}

/**
 * 轮末收口（**一轮的唯一收尾出口**）：关轮 + 提示行 → 结清剩余持有 → 放闸 → 熔断 → 尾帧
 *
 * 实收已在各步落账（§11.2），这里只收「剩下的那部分」。放闸与熔断排在事务**之外**、尽力而为 ——
 * 事务回滚时闸若跟着回滚，这条会话就被自己锁死了（P0-21）。
 */
export async function closeTurnTail(params: CloseTurnTailParams): Promise<void> {
  try {
    await runWithWriteRetry(
      'closeTurnTail',
      () =>
        prisma.$transaction(
          async (tx) => {
            await writeSessionEvents(tx, params.sessionId, buildClosingRows(params));
            // 结清必须是**无条件**的：一次报错（零计费）也要结清，否则用户被自己没花掉的额度挡在门外
            await releaseTurnReservation(tx, params.reservation.reservationId);
            await tx.askSession.update({
              where: { id: params.sessionId },
              data: { updatedAt: new Date() },
            });
          },
          { timeout: 10000 },
        ),
    );
  } catch (error) {
    console.error('[Ask Turn Tail Failed]', error);
    // 这条路的终点：结清随回滚失效，而这一轮再也到不了另一个释放点 ⇒ 事务外补还（失败只 warn）
    await releaseTurnReservationQuietly({
      reservationId: params.reservation.reservationId,
      userId: params.userId,
      period: params.reservation.period,
      exit: 'settlement-failed',
    });
  } finally {
    await releaseSessionTurnQuietly(params.sessionId, params.sessionTurnToken);
    await maybeDisableChannel(params);
    await sendTrailingFrames(params);
  }
}

/**
 * 关轮批：`turn/end` + 可选提示行。上游失败也要落一条：错误帧只发给本次连接，
 * 刷新后 `errorCode` 只剩类别（404 这类具体状态会丢）；提示行存完整人话。
 */
function buildClosingRows(params: CloseTurnTailParams): SessionEventInput[] {
  const time = Date.now();
  const rows: SessionEventInput[] = [
    buildTurnEndEvent({
      turn: params.turn,
      reason: toTurnEndReason(params.reason),
      time,
      errorCode: params.errorCode,
    }),
  ];
  if (params.stopMessage) {
    rows.push(buildNoticeEvent({ text: formatNoticeText(params.stopMessage), time }));
  } else if (params.failure) {
    rows.push(buildNoticeEvent({ text: formatNoticeText(params.failure.userFacingMessage), time }));
  }
  return rows;
}

/**
 * 通道熔断：上游报欠费或鉴权失败时把这个条目下线
 *
 * 条件触发 + 失败只 warn：熔断失败不该影响这一轮的收尾（帧还必须发出去、闸还必须放）。
 */
async function maybeDisableChannel(params: CloseTurnTailParams): Promise<void> {
  const failureClass = params.failure?.errorClass;
  if (!params.channel || !failureClass) return;
  if (failureClass !== 'insufficient_quota' && failureClass !== 'auth_failed') return;

  try {
    await disableModel(params.channel.id, `上游通道异常自动熔断: ${failureClass}`);
  } catch (error) {
    console.warn('[Ask Channel Disable Failed]', { modelId: params.channel.id, error });
  }
}

/** 尾帧顺序：`error`（失败且没内容）**或** `usage` + `done`，最后一定关流 */
async function sendTrailingFrames(params: CloseTurnTailParams): Promise<void> {
  try {
    if (params.failure && !params.hasAnswer) {
      params.io.sendFrame({
        type: 'error',
        code: toErrorFrameCode(params.failure),
        message: params.failure.userFacingMessage,
      });
      return;
    }

    const atom = await buildUsageAtom(params);
    if (atom) params.io.sendFrame({ type: 'usage', atom });

    params.io.sendFrame({
      type: 'done',
      messageId: params.lastAssistantMessageId ?? '',
      errorCode: params.errorCode,
    });
  } catch (error) {
    console.warn('[Ask Trailing Frames Failed]', error);
  } finally {
    params.io.closeStream();
  }
}

/**
 * 用量 atom（整轮的汇总）：token 按 `calls[]` 求和，**花费按每一次调用自己的模型**分别折算后相加
 *
 * failover 换过通道时两段的价目不同，拿最后一趟的型号算全轮会算错钱 —— 报价按请求发生时刻取
 * （官方分峰 / 闲时两档差 2 倍）。
 */
async function buildUsageAtom(params: CloseTurnTailParams): Promise<StreamUsageAtom | null> {
  const { usage } = params;
  if (usage.totalTokens <= 0) return null;

  const pricingTable = await getPricingTable();
  const requestAt = new Date(Date.now() - params.latencyMs);
  let costCnyMicro = 0;

  for (const call of usage.calls) {
    const cost = calculateModelCostMicro(
      call.model,
      call.inputTokens,
      call.outputTokens,
      call.cachedTokens,
      requestAt,
      pricingTable,
    );
    costCnyMicro += cost.costCnyMicro ?? 0;
  }

  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedTokens: usage.cachedTokens,
    costCnyMicro,
    estimated: !usage.hasAuthoritative,
    latencyMs: params.latencyMs,
    model: usage.calls.at(-1)?.model,
    protocol: 'openai/v1/chat.completions · stream',
  };
}

/** 上游错误类别 → `error` 帧的三档码（帧的联合类型只有这三种，别把原始 class 直接透出去） */
function toErrorFrameCode(failure: UpstreamErrorInfo): 'quota_exhausted' | 'model_unavailable' | 'upstream_error' {
  if (failure.errorClass === 'insufficient_quota') return 'quota_exhausted';
  if (failure.errorClass === 'auth_failed') return 'model_unavailable';
  return 'upstream_error';
}
