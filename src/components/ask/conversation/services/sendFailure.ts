/**
 * 一次发送动作被服务端拒掉（HTTP 非 200 ⇒ 开轮事务整笔回滚）之后，客户端该做什么。
 *
 * 判据只有一条：**这一轮落库了没有**。划词弹窗与工作台共用这张表，不许各写一份。
 * ⚠️ 「已落库但没答完」不走这里 —— 那是回答气泡上的「未完成」徽标（`outcome`）。
 */

export type SendFailureDisposition = 'undo' | 'failed';

export interface SendFailureHandling {
  /**
   * `undo`：本地那一对乐观消息**不是**真实的一轮（真那一轮已在库里）⇒ 撤掉、不提示
   * `failed`：本轮没落库 ⇒ 提问气泡挂失败态（红叹号 + 原因），可重发同一次动作
   */
  disposition: SendFailureDisposition;
  /** `failed` 时红叹号可不可点（`undo` 恒 false —— 它不渲染失败态） */
  retryable: boolean;
}

/** 「这一次发送动作已经有归宿了」⇒ 本地那一对不是新的一轮 */
const UNDO_CODES: Record<string, true> = {
  duplicate_request: true,
};

/** 落库失败但**重发同一个键也没用**：形状非法 / 越权 / 上界 —— 再点一次只会再被同样地拒 */
const UNRETRYABLE_CODES: Record<string, true> = {
  context_full: true,
  prompt_too_long: true,
  invalid_session_id: true,
  invalid_client_request_id: true,
  session_limit_reached: true,
  insufficient_for_request: true,
};

/**
 * 服务端给了 `retryable` 就以它为准；没给（预扣拒绝、归属 403/404）按状态码兜底：
 * 429 / 5xx 是「现在不行」，其余是「这次请求本身不成立」。
 */
export function classifySendFailure(input: {
  code?: string;
  serverRetryable?: boolean;
  status: number;
}): SendFailureHandling {
  const { code, serverRetryable, status } = input;

  // 会话闸挡住的是「这条会话还有一轮在飞」，不是这次请求本身不成立：抢闸失败时整笔回滚、库里零写入，
  // 于是同键重投**安全** —— 等对面答完点重试即可（不在 `UNDO_CODES` 里正是为此：撤了就没得重试了）
  if (code === 'session_busy') return { disposition: 'failed', retryable: true };
  if (code && UNDO_CODES[code]) return { disposition: 'undo', retryable: false };
  if (code && UNRETRYABLE_CODES[code]) return { disposition: 'failed', retryable: false };

  return { disposition: 'failed', retryable: serverRetryable ?? (status === 429 || status >= 500) };
}
