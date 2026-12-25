/**
 * 会话历史那一段的 token 基线（**模型视图**）：投影 → 循环消息 → 典型值估计。
 *
 * 与装配同源（同一个 `projectSession` / `toLoopMessages`）：压缩后界面仍显示全部轮，只有模型视图会变短，
 * 额度圆环要的是后者。这份计算住在这里而不是路由里，读端点因此不必碰 `.messages`。
 */

import type { CostModel } from '@/agent/context/tokenEstimate';
import { projectSession, toLoopMessages } from '@/agent/events/sessionProjection';
import type { SessionEvent } from '@/agent/events/sessionEvents';
import { estimateInputTypicalTokens } from '@/agent/turns/usage';

/** 估算一段会话历史在模型视图里占多少 token */
export function estimateConversationBaselineTokens(params: {
  events: readonly SessionEvent[];
  envelopeSeed: string;
  costModel: CostModel;
}): number {
  const messages = toLoopMessages(projectSession(params.events).messages, params.envelopeSeed);
  return estimateInputTypicalTokens(messages, params.costModel);
}
