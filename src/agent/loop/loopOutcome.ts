import type { AgentLoopStopReason } from '@/agent/loop/loopGuards';
import type { LoopAccountingTotals } from '@/agent/loop/loopAccounting';
import type { AgentLoopOutcome } from '@/agent/loop/agentLoop';

/**
 * 把「计数器 + 停因」摊成 `AgentLoopOutcome`（纯函数）：`conclude` 里唯一能纯化的那半 ——
 * 边界纪律动状态，这里只搬数据。字段**逐个列**（不 `...totals`），将来给计数器加字段它不会悄悄漏进结论形状。
 */
export function toLoopOutcome(params: {
  totals: LoopAccountingTotals;
  stopReason: AgentLoopStopReason;
  stopMessage: string | null;
  elapsedMs: number;
}): AgentLoopOutcome {
  const { totals } = params;
  return {
    finalResult: totals.finalResult,
    stopReason: params.stopReason,
    stopMessage: params.stopMessage,
    modelCallCount: totals.modelCallCount,
    toolCallCount: totals.toolCallCount,
    totalInputTokens: totals.totalInputTokens,
    totalOutputTokens: totals.totalOutputTokens,
    totalCachedTokens: totals.totalCachedTokens,
    anyEstimatedUsage: totals.anyEstimatedUsage,
    elapsedMs: params.elapsedMs,
  };
}
