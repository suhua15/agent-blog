/**
 * 一轮的终局（界面那根轴）：比 `ProjectedTurn.reason` 粗
 *
 * 缺省（不出现）= 还没有终局（正在生成），由视图的 `isGenerating` 表达；日志派生侧永远给值。
 * 没有结束边界时按墙钟上限分 `running` / `interrupted`；`error` 是有结束边界但以失败收尾。
 */
export type TurnOutcome = 'running' | 'ok' | 'aborted' | 'interrupted' | 'error';

/**
 * 投影里那条 `reason`：落库的 `TurnEndReason`（四种）加上冷读补的两档 ——
 * `running`（未结束但还在墙钟上限内）与 `interrupted`（已过线：写者不可能还活着）。
 */
export type ProjectedTurnReason = 'completed' | 'max_steps' | 'aborted' | 'error' | 'running' | 'interrupted';

/**
 * 结束原因 → 终局的**唯一一份**映射（客户端装配 / 后台审计 / 列表预览三条路都消费它）
 *
 * ⚠️ 必须待在**叶子模块**：它一住进 `sessionProjection.ts`，整个投影连带信封封装都会被拖进浏览器包。
 */
export function deriveOutcome(reason: ProjectedTurnReason): TurnOutcome {
  if (reason === 'aborted') return 'aborted';
  if (reason === 'running') return 'running';
  if (reason === 'interrupted') return 'interrupted';
  if (reason === 'error') return 'error';
  return 'ok';
}
