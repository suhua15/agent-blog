/**
 * 一次**通道请求**：构造请求体 → fetch → 解析 SSE → 三档墙钟，产出交给 `LoopModelCallResult`。
 *
 * 不认识「还有几条候选、还试不试」（在 `channelFailover` / `modelRetry`），也不认通道从哪来（`channelPool`）。
 */

import { appendModelOutputDelta, type ModelOutputBlock } from '@/agent/loop/modelOutput';
import { toLoopToolCall, toWireMessages } from '@/agent/loop/loopWire';
import type { LoopMessage, LoopModelCallResult, LoopToolCall } from '@/agent/loop/agentLoop';
import {
  buildUpstreamTimeoutError,
  buildUpstreamTransportError,
  classifyUpstreamError,
  type UpstreamErrorInfo,
} from '@/agent/upstream/upstreamClassify';
import { UpstreamRequestError } from '@/agent/upstream/upstreamRequestError';
import { parseChatCompletionStream } from '@/agent/upstream/sse';
import { DEFAULT_WALL_CLOCK_BUDGETS, type WallClockBudgets } from '@/agent/upstream/requestWallClock';
import { AGENT_TOOL_DECLARATIONS } from '@/agent/tool';
import type { ModelRouteResult } from '@/agent/types';

export interface ChannelRequestParams {
  /** 这一趟要用哪条通道（Key + baseUrl + 型号三件一起给，别让它们从两处各取一半） */
  channel: ModelRouteResult;
  messages: LoopMessage[];
  /** 这一步是否声明工具（`false` ⇒ 请求体不带 `tools`） */
  toolsEnabled: boolean;
  maxOutputTokens: number;
  signal: AbortSignal;
  /** 墙钟三档的注入点（生产不传；探针把三档压到毫秒级用） */
  wallClock?: Partial<WallClockBudgets>;
  /** 增量出口：`reasoning` 也走这里（思考块要实时，见 §11.6） */
  onDelta: (text: string, channel: 'text' | 'reasoning') => void;
}

/**
 * 上游已经**吐出过正文**之后才失败：那段正文是用户付过钱的东西，必须交回上层归档
 *
 * 「已吐正文绝不重试」与「部分产出照常收尾」是同一条纪律的两面 —— 抛一个光秃秃的错误会把
 * 那半截回答连同它的 token 一起丢掉（单跳时代它靠流状态兜住，循环里只能随异常带走）。
 */
export class UpstreamPartialError extends Error {
  constructor(
    readonly upstreamError: UpstreamErrorInfo,
    readonly partial: LoopModelCallResult,
  ) {
    super(`上游在产出正文后失败：${upstreamError.errorClass}`);
    this.name = 'UpstreamPartialError';
  }
}

/** 三档定时器的句柄（Node 与浏览器下不是同一个类型，收在一处命名，别在签名里写 `ReturnType`） */
type TimerHandle = ReturnType<typeof setTimeout>;

/** 跑**一次**通道请求：构造请求体 + fetch + SSE 解析 + 三档墙钟 —— 产出装进 `LoopModelCallResult`（失败即抛） */
export async function runChannelRequest(params: ChannelRequestParams): Promise<LoopModelCallResult> {
  const { channel, messages, toolsEnabled, maxOutputTokens, signal } = params;
  const budgets: WallClockBudgets = { ...DEFAULT_WALL_CLOCK_BUDGETS, ...params.wallClock };
  const startedAt = Date.now();
  const upstreamController = new AbortController();

  let timedOut = false;
  let timeoutError: UpstreamErrorInfo | null = null;
  let lastActivityAt = startedAt;

  const contentBlocks: ModelOutputBlock[] = [];
  const toolCalls: LoopToolCall[] = [];
  const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, authoritative: false };
  let finishReason: string | null = null;

  let firstEventTimer: TimerHandle | undefined;
  let idleTimer: TimerHandle | undefined;
  const totalTimer = setTimeout(() => fireWallClock('total'), budgets.totalMs);

  function clearTimers(): void {
    clearTimeout(firstEventTimer);
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
  }

  // 到点一律先挂 timeout 类错误再 abort ⇒ 走「上游报错」那档（不是 `aborted` —— 否则界面会把
  // 「上游太慢」显示成「你按了停止」）
  function fireWallClock(kind: 'first-event' | 'idle' | 'total'): void {
    if (timedOut) return;
    timedOut = true;
    console.warn('[Ask Wall Clock Fired]', {
      kind,
      channel: channel.model.apiModel,
      sinceLastActivityMs: Date.now() - lastActivityAt,
      budgets,
    });
    timeoutError = buildUpstreamTimeoutError();
    upstreamController.abort();
  }

  // 收到任何数据：首事件档退场、空闲档重置 —— 长思考只要在吐增量就永远不会被掐
  function noteActivity(): void {
    lastActivityAt = Date.now();
    clearTimeout(firstEventTimer);
    firstEventTimer = undefined;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => fireWallClock('idle'), budgets.idleMs);
  }

  firstEventTimer = setTimeout(() => fireWallClock('first-event'), budgets.firstEventMs);
  const abortUpstream = () => upstreamController.abort();
  signal.addEventListener('abort', abortUpstream);

  /** 到这一刻为止已经产出的东西（异常路径要把它们带走，见 `UpstreamPartialError`） */
  function snapshot(aborted: boolean): LoopModelCallResult {
    return {
      contentBlocks,
      finishReason,
      toolCalls,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
      reasoningTokens: usage.reasoningTokens,
      hasAuthoritativeUsage: usage.authoritative,
      latencyMs: Date.now() - startedAt,
      aborted,
    };
  }

  try {
    const response = await fetch(`${channel.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${channel.apiKey}` },
      body: JSON.stringify({
        model: channel.model.apiModel,
        messages: toWireMessages(messages),
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: maxOutputTokens,
        // 空数组不下发该字段：不声明工具的请求形状与从前逐字节一致（前缀缓存也认这个形状）
        ...(toolsEnabled ? { tools: AGENT_TOOL_DECLARATIONS } : {}),
      }),
      signal: upstreamController.signal,
    });

    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => '');
      console.error('[Ask Upstream Error]', response.status, errorText);
      throw new UpstreamRequestError(classifyUpstreamError(response.status, errorText));
    }

    await parseChatCompletionStream(response.body, {
      onActivity: noteActivity,
      onDelta: (delta) => {
        appendModelOutputDelta(contentBlocks, 'text', delta);
        params.onDelta(delta, 'text');
      },
      onReasoning: (delta) => {
        // 思考**不进回答**：它只作展示与审计（装配侧只取 text 块），这里两类增量走同一个出口
        appendModelOutputDelta(contentBlocks, 'reasoning', delta);
        params.onDelta(delta, 'reasoning');
      },
      onToolCallComplete: (call) => toolCalls.push(toLoopToolCall(call)),
      onUsage: (raw) => {
        usage.inputTokens = raw.promptTokens;
        usage.outputTokens = raw.completionTokens;
        usage.cachedTokens = raw.cachedTokens;
        usage.reasoningTokens = raw.reasoningTokens;
        usage.authoritative = true;
      },
      onFinishReason: (reason) => {
        finishReason = reason;
      },
    });
  } catch (error) {
    // 墙钟到点：如实报「上游太慢」，让外层按剩余墙钟决定还值不值得再试
    if (timedOut && timeoutError) throw new UpstreamPartialError(timeoutError, snapshot(false));

    // 用户中断：不抛 —— 已生成的内容照常归档（循环靠 `aborted` 判定，与从前单跳同语义）
    if (signal.aborted) {
      return snapshot(true);
    }

    if (error instanceof UpstreamRequestError) {
      throw new UpstreamPartialError(error.info, snapshot(false));
    }

    throw new UpstreamPartialError(buildUpstreamTransportError(), snapshot(false));
  } finally {
    clearTimers();
    signal.removeEventListener('abort', abortUpstream);
  }

  return snapshot(false);
}
