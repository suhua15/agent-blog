import { runChannelRequest } from '@/agent/driver/channelRequest';
import type { ChannelPool } from '@/agent/models/channelPool';
import type { LoopMessage, LoopModelCallResult } from '@/agent/loop/agentLoop';
import type { WallClockBudgets } from '@/agent/upstream/requestWallClock';

/**
 * 一次尝试：从池子里解析出通道 → 打一次上游 → 把产出交回编排
 *
 * 「一次请求怎么打」（请求体形状 / 三档墙钟 / SSE 解析）在 `channelRequest`；这里只做两件事：
 * 接上池子，以及把**不可重试的判据**接出去 —— 任何增量到达都算上游花过钱（见 `modelRetry.ts` §1.1）。
 */
export interface ChannelAttemptParams {
  pool: ChannelPool;
  /** 本次要用的通道 id（候选之一；解析出来才知道 Key / baseUrl / 型号） */
  channelId: string;
  messages: LoopMessage[];
  /** 这一步是否声明工具（`false` ⇒ 请求体不带 `tools`） */
  toolsEnabled: boolean;
  maxOutputTokens: number;
  signal: AbortSignal;
  /** 墙钟三档的注入点（生产不传；探针把三档压到毫秒级用） */
  wallClock?: Partial<WallClockBudgets>;
  /** 上游一吐出任何增量就回调：**调用方据此把这次尝试标成不可重试** */
  noteOutput: () => void;
  /** 增量出口：`reasoning` 也走这里 */
  onDelta: (text: string, channel: 'text' | 'reasoning') => void;
}

/**
 * 打一次：失败**原样抛**（是重试还是换通道由 `modelRetry` 判），成功交回该次调用的产出
 *
 * @throws `UpstreamPartialError`（上游报错 / 到点，带走已产出的内容）或解析失败时的 404 类错误
 */
export async function runChannelAttempt(
  params: ChannelAttemptParams,
): Promise<LoopModelCallResult> {
  const channel = await params.pool.resolve(params.channelId);
  return runChannelRequest({
    channel,
    messages: params.messages,
    toolsEnabled: params.toolsEnabled,
    maxOutputTokens: params.maxOutputTokens,
    signal: params.signal,
    wallClock: params.wallClock,
    onDelta: (text, channelKind) => {
      // 上游已经花过钱了：任何增量都算「不可重试」的判据（§1.1）
      params.noteOutput();
      params.onDelta(text, channelKind);
    },
  });
}
