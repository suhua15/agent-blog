import { normalizeErrorCode } from '@/agent/events/steps';
import { UpstreamPartialError } from '@/agent/driver/channelRequest';
import { classifyFinishReason, type UpstreamErrorInfo } from '@/agent/upstream/upstreamClassify';
import { UpstreamRequestError } from '@/agent/upstream/upstreamRequestError';
import type { LoopModelCallResult } from '@/agent/loop/agentLoop';

/**
 * 细码推导：**哪一段出错**决定了码落在哪一行（步级 → `step/end`，轮级 → `turn/end`）
 *
 * 纯函数、不读时钟、不碰 IO —— 判据集中在这里，改口径只改一处（2026-10-16 那次「步级码冒充轮级结论」
 * 就是散在驱动里各写一遍造成的，见 `10-…` §11.11）。
 */

/** 结构化错误信息（`UpstreamPartialError` 带的就是它） */
export function isUpstreamErrorInfo(value: unknown): value is UpstreamErrorInfo {
  return typeof value === 'object' && value !== null && 'errorClass' in value;
}

/**
 * 异常 → 结构化的上游错误信息（**唯一解包处**）
 *
 * `UpstreamPartialError` 把真实分类藏在 `upstreamError` 里：不先摊平，`timeout` / `rate_limited`
 * 会被洗成凭空的 500 类或 `transport_error`（2026-10-17 查实：那两类行记的原因全是假的）。
 */
export function toUpstreamInfo(error: unknown): UpstreamErrorInfo {
  if (isUpstreamErrorInfo(error)) return error;
  if (error instanceof UpstreamPartialError) return error.upstreamError;
  if (error instanceof UpstreamRequestError) return error.info;
  // 我们自己抛的普通异常：记 unknown，不冒充上游 5xx
  return {
    errorClass: 'unknown',
    httpStatus: 0,
    retryable: false,
    userFacingMessage: `模型调用失败（${error instanceof Error ? error.message : '原因未识别'}）`,
  };
}

/** 失败 → 落库用的细码（只认小写下划线形态；认不出就不落码，别塞脏字符串进去） */
export function toErrorCode(error: unknown): string | null {
  if (!error) return null;
  return normalizeErrorCode(toUpstreamInfo(error).errorClass);
}

/** 一步的结束原因 → 该步细码（落 `step/end`：被 max_tokens 截断 / 内容被过滤 / 上游中断 …） */
export function answerFinishCode(result: LoopModelCallResult | null): string | null {
  if (!result?.finishReason) return null;
  return classifyFinishReason(result.finishReason).errorCode;
}

/** 一步的细码：调用失败 / 回答被砍（取先到的那个）—— 唯一消费方是 `stepBatch` 的 `step/end` */
export function resolveStepErrorCode(params: {
  failure: unknown;
  answerResult: LoopModelCallResult | null;
}): string | null {
  return toErrorCode(params.failure) ?? answerFinishCode(params.answerResult);
}

/**
 * 轮级细码的候补：**只认「回答被砍」那几档**，排除「未识别的结束原因」
 *
 * 后者答不了「这一轮为什么停」—— 我们停是因为模型**答完了**，那个值只是它给的理由我们不认识；
 * 它留在步级（`step/end`）与上游日志里，不该冒充轮级结论（§11.2：轮级细码只认两档预算 + 上游类别）。
 */
export function turnFinishCode(result: LoopModelCallResult | null): string | null {
  const code = answerFinishCode(result);
  return code && code !== 'unknown_finish_reason' ? code : null;
}
