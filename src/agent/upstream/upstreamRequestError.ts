import type { UpstreamErrorInfo } from '@/agent/upstream/upstreamClassify';

/**
 * 上游失败的结构化载体：把 `classifyUpstreamError` 的判定带过异常边界
 *
 * 【为什么需要它】失败判定那一侧只看得到异常对象；没有这个类就只能一律当「可重试」，
 * 于是 401 / 402 也会被重试 —— 同一堵墙撞三次，白烧站长的钱。
 */
export class UpstreamRequestError extends Error {
  readonly httpStatus: number;
  readonly errorClass: UpstreamErrorInfo['errorClass'];
  readonly retryable: boolean;

  /** 入参就是 `classifyUpstreamError` 的返回值（§10.4 批 0 的契约）：判定随异常一起过边界 */
  constructor(readonly info: UpstreamErrorInfo) {
    super(info.userFacingMessage);
    this.name = 'UpstreamRequestError';
    this.httpStatus = info.httpStatus;
    this.errorClass = info.errorClass;
    this.retryable = info.retryable;
  }
}
