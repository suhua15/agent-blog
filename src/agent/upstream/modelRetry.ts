import { UpstreamRequestError } from '@/agent/upstream/upstreamRequestError';
import { toUpstreamInfo } from '@/agent/driver/outcomeCodes';
import type { UpstreamErrorClass } from '@/agent/upstream/upstreamClassify';

/**
 * 模型调用的**重试与 failover**（免费路径的循环驱动用；策略与判据见 `10-…` §1.1）
 *
 * 候选是**通道**（池子里的一条条目：Key + baseUrl + 型号）而不是型号名 —— 同一型号可能有多条。
 * 两条不重试：已经吐出过正文的（上游已为那半截计费）、流已正常结束但用途是「资源不足」的。
 */

/** 重试策略：同一个通道最多几次、退避怎么走 */
export interface ChannelRetryPolicy {
  /** **同一个通道**最多尝试几次（含首次）；超过它才换通道 */
  maxAttemptsPerChannel: number;
  /** 首次退避时长（毫秒） */
  baseDelayMs: number;
  /** 单次退避上限（毫秒） */
  maxDelayMs: number;
}

/**
 * 缺省策略：同通道 3 次、退避 0.6s → 1.2s（封顶 3s）
 *
 * 3 次而不是 2 次：429 / 5xx 多是秒级抖动，一次常常不够，而最坏也只多等约 1.8 秒。
 * 不加随机抖动：抖动是给并发客户端打散重试波峰的，而一个用户一次只跑一轮 —— 且确定性才好复现验证。
 */
export const DEFAULT_CHANNEL_RETRY_POLICY: ChannelRetryPolicy = {
  maxAttemptsPerChannel: 3,
  baseDelayMs: 600,
  maxDelayMs: 3_000,
};

/** 这次为什么没直接结束 */
export type ChannelRetryReason =
  /** 同一个通道再来一次（可重试的瞬时故障） */
  | 'retry_same_channel'
  /** 这个通道试完了，换下一个 */
  | 'switch_channel';

/** 每一次「再试」之前回调一次，供轨迹与界面说明「现在在等什么」 */
export interface ChannelRetryNotice {
  reason: ChannelRetryReason;
  /** 下一次尝试要用的通道标识（展示名由驱动映射） */
  channel: string;
  /** 下一次是该通道的第几次尝试（1 = 首次） */
  attempt: number;
  /** 触发重试的错误类别（摊平 `UpstreamPartialError` 后的真实分类，见 `toUpstreamInfo`） */
  errorClass: UpstreamErrorClass;
  /** 等待时长（毫秒）；换通道时为 0 —— 等只会让用户白等一次退避 */
  delayMs: number;
}

/** 一轮「重试 + failover」的最终结论 */
export type ChannelCallOutcome<Result> =
  /** 拿到了结果（`channel` 是真正服务这次调用的那条） */
  | { status: 'settled'; value: Result; channel: string; attempts: number }
  /** 所有候选的所有尝试都失败了 —— `error` 是**最后一次**失败，由调用方原样抛出 */
  | { status: 'exhausted'; error: unknown; channel: string; attempts: number }
  /** 用户中断（在尝试中或退避等待中） */
  | { status: 'aborted' };

export interface CallModelWithFailoverParams<Result> {
  /** 依次尝试的通道标识：首选在前，候选在后（空白项剔除、重复项去重） */
  channels: readonly string[];
  /** 覆盖缺省策略的任意几项 */
  policy?: Partial<ChannelRetryPolicy>;
  /**
   * 跑一次尝试
   *
   * @param channel 本次要用的通道
   * @param attempt 该通道的第几次尝试（1 = 首次）
   * @param onOutput **一旦收到正文增量就必须调用它**（哪怕一个字）—— 它是「不可重试」的判据
   */
  attempt: (params: { channel: string; attempt: number; onOutput: () => void }) => Promise<Result>;
  signal: AbortSignal;
  /**
   * 还剩多少墙钟可用于重试（毫秒）；`undefined` = 不设限
   *
   * 判据（§1.1）：剩得比这次退避还少就不再试 —— 试下去只会把用户拖到墙钟护栏那把硬闸上。
   */
  remainingWallClockMs?: () => number;
  /** 注入的等待（探针传一个立即 resolve 的实现，不真的睡） */
  wait?: (delayMs: number, signal: AbortSignal) => Promise<void>;
  /** 每次重试 / 换通道前回调 */
  onRetry?: (notice: ChannelRetryNotice) => void;
}

/**
 * 判定一次失败是否值得**在同一个通道上**重试：HTTP 层的听 `classifyUpstreamError`
 * （429 / 5xx / 超时 = 可重试；402 欠费、401/403 鉴权 = 不可重试），非 HTTP 层的上游根本没回话，
 * 按瞬时故障处理。⚠️ 换通道不受此限 —— 换通道正是为了兜住不可重试那一类。
 */
export function isRetryableChannelFailure(error: unknown): boolean {
  if (error instanceof UpstreamRequestError) return error.retryable;
  return true;
}

/**
 * 跑一轮「同通道重试 + 跨通道 failover」
 *
 * 顺序：通道 A 试到次数用尽（或撞上不可重试的失败）→ 通道 B 同样来一遍 → 全部失败则把
 * **最后一次**错误交还调用方抛出（保持「模型调用失败时循环原样抛出」的既有契约）。
 */
export async function callModelWithFailover<Result>(
  params: CallModelWithFailoverParams<Result>,
): Promise<ChannelCallOutcome<Result>> {
  const policy: ChannelRetryPolicy = { ...DEFAULT_CHANNEL_RETRY_POLICY, ...params.policy };
  const wait = params.wait ?? waitWithAbort;
  const candidates = normalizeChannels(params.channels);

  if (candidates.length === 0) {
    throw new Error('callModelWithFailover 至少需要一条通道');
  }

  const maxAttempts = Math.max(1, policy.maxAttemptsPerChannel);
  let totalAttempts = 0;
  let lastError: unknown = null;
  let lastChannel = candidates[0];

  // 依次尝试每个通道，每个通道最多重试 maxAttempts 次
  for (let channelIndex = 0; channelIndex < candidates.length; channelIndex += 1) {
    const channel = candidates[channelIndex];
    lastChannel = channel;
    const hasNextChannel = channelIndex + 1 < candidates.length;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      // 每进入一次尝试之前都查一次中断：与循环「后续步不再发起」同一条纪律
      if (params.signal.aborted) return { status: 'aborted' };

      totalAttempts += 1;
      let emittedOutput = false;

      try {
        const value = await params.attempt({
          channel,
          attempt,
          onOutput: () => {
            emittedOutput = true;
          },
        });
        return { status: 'settled', value, channel, attempts: totalAttempts };
      } catch (error) {
        lastError = error;

        // 用户点了停止：不是故障，绝不能当成故障去重试
        if (params.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return { status: 'aborted' };
        }

        // 已经吐过正文：重试会让同一段内容再流一遍，而且那一截多半已被上游计费（见文件头）
        if (emittedOutput) return { status: 'exhausted', error, channel, attempts: totalAttempts };

        const canRetrySameChannel = isRetryableChannelFailure(error) && attempt < maxAttempts;
        if (!canRetrySameChannel && !hasNextChannel) {
          return { status: 'exhausted', error, channel, attempts: totalAttempts };
        }

        const nextChannel = canRetrySameChannel ? channel : candidates[channelIndex + 1];
        const delayMs = canRetrySameChannel ? backoffDelayMs(attempt, policy) : 0;

        // 剩余墙钟比这次退避还少 ⇒ 不再试（否则只会把用户拖到墙钟护栏那把硬闸上）
        const remainingMs = params.remainingWallClockMs?.();
        if (remainingMs !== undefined && remainingMs <= delayMs) {
          return { status: 'exhausted', error, channel, attempts: totalAttempts };
        }

        params.onRetry?.({
          reason: canRetrySameChannel ? 'retry_same_channel' : 'switch_channel',
          channel: nextChannel,
          attempt: canRetrySameChannel ? attempt + 1 : 1,
          errorClass: toUpstreamInfo(error).errorClass,
          delayMs,
        });

        if (delayMs > 0) {
          await wait(delayMs, params.signal);
          // 退避期间用户点了停止：别再发起下一次尝试
          if (params.signal.aborted) return { status: 'aborted' };
        }

        if (!canRetrySameChannel) break;
      }
    }
  }

  return { status: 'exhausted', error: lastError, channel: lastChannel, attempts: totalAttempts };
}

/**
 * 剔除空白与重复的通道标识
 *
 * 去重是**必须**的：候选表里出现同一个标识（池子里两条指向同一个 Key + baseUrl）时，
 * failover 会白打一次完全相同的请求 —— 既慢又可能再撞一次同样的错。
 */
function normalizeChannels(channels: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of channels) {
    const trimmed = candidate.trim();
    if (!trimmed) {
      continue;
    }

    const identity = trimmed.toLowerCase();
    if (seen.has(identity)) {
      continue;
    }

    seen.add(identity);
    result.push(trimmed);
  }
  return result;
}

/** 指数退避（封顶）：第 1 次失败等 `baseDelayMs`，第 2 次等两倍，以此类推 */
function backoffDelayMs(failedAttempt: number, policy: ChannelRetryPolicy): number {
  const raw = policy.baseDelayMs * 2 ** (failedAttempt - 1);
  return Math.min(policy.maxDelayMs, Math.max(0, raw));
}

/** 可中断的等待：中断时要**立刻醒来** —— 用户点了停止，不该让他等满一次退避才看到「已停止」 */
function waitWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const finish = (): void => {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
    resolve();
  };
  const timer = setTimeout(finish, delayMs);
  signal.addEventListener('abort', finish, { once: true });
  return promise;
}
