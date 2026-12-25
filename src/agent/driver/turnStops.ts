/**
 * 本轮的两种**内部停止信号**：用户中断、预算闸拦下这一步
 *
 * 它们都不是「失败」：既然要收尾而不是报错，就用异常做**从内核里跳出来的传送带** —— 内核只在异常路径上
 * 走 `failTurnWithError`，收尾照样关轮 / 结清 / 放闸（`endTurn` 再按事实改写成 `aborted` 或两档码）。
 */

/** 用户的停止 / 断流：不是失败 —— 收尾按 `aborted` 走，界面不该看到 ⚠️ */
export class TurnAbortedError extends Error {}

/** 每步闸拦住了这一步（§11.2）：收尾走 `turn/end` 的两档细码，不新增 HTTP 错误码 */
export class TurnBudgetStopError extends Error {
  constructor(
    readonly errorCode: 'quota_exhausted' | 'turn_budget_exhausted',
    readonly stopMessage: string,
  ) {
    super(stopMessage);
  }
}

/**
 * 预算两档停下时给用户的话（措辞纪律同 `LOOP_STOP_MESSAGE`：只承诺**这一轮**发生了什么，
 * 不把「检索能力不足」翻译成「你问得不对」）
 */
export const BUDGET_STOP_MESSAGE: Record<'quota_exhausted' | 'turn_budget_exhausted', string> = {
  quota_exhausted: '本轮的免费额度已用完，为不再增加花费已停止，**这次没有生成完整回答**。',
  turn_budget_exhausted:
    '本轮的上下文已满（留给回答的余量不够了），为不再增加花费已停止，**这次没有生成完整回答**。',
};
