import type { AgentStepEvent } from '@/agent/events/steps';

/**
 * 归组用得上的**最小消息形状**
 *
 * 刻意只要求 `id` 与 `role`：`AskMessageItem`（当前对话）与历史列表的原始消息
 * 形状不同，但这两个字段都有 —— 归组规则只依赖它们，不必让两边先统一类型。
 */
export interface StepAnchorMessage {
  id: string;
  role: string;
}

/**
 * 把一次会话的步骤轨迹按**助手消息**归组
 *
 * 【现在谁还在用】只剩**后台审计**（`AskAdminManager`）：它读的是「一行一条消息」的行形状，
 * 而行形状里没有「哪条回答配哪次提问」——只能顺着消息顺序推。
 * 前台对话、历史问答展开、后台控制台已改吃事件日志投影，投影的每一轮自带
 * `questionMessageId`，锚点匹配在 `@/components/ask/utils/sessionTimeline` 里退化成一次查表。
 *
 * 【规则本身】服务端存的是步骤的 `userMessageId` —— 指向**本轮提问**那条消息；而界面要把轨迹
 * 挂在**回答**上（那才是用户盯着看的东西）。会话是线性的（user → assistant → user → assistant），
 * 所以「这条回答属于哪次 run」就是「它前面最近的那条 user 消息」。
 *
 * 这个映射**不需要额外字段**，也不会因为助手消息的 ID 被替换（占位 → 归档 UUID）而失效 ——
 * 用的是提问那条 ID，它自始至终不变。
 */
export function groupStepsByAssistantMessage(
  messages: readonly StepAnchorMessage[],
  steps: readonly AgentStepEvent[],
): Map<string, AgentStepEvent[]> {
  const stepsByAssistantMessage = new Map<string, AgentStepEvent[]>();
  if (steps.length === 0) return stepsByAssistantMessage;

  // 根据用户消息id对step进行分组
  const stepsByAnchor = new Map<string, AgentStepEvent[]>();
  for (const step of steps) {
    const bucket = stepsByAnchor.get(step.userMessageId);
    if (bucket) bucket.push(step);
    else stepsByAnchor.set(step.userMessageId, [step]);
  }

  /** 当前所在的 run 锚点（最近一条 user 消息的 ID） */
  let currentAnchor: string | null = null;

  for (const message of messages) {
    // 遇到 user → 记锚点（这个 user 后面的 assistant 是它的回答）
    if (message.role === 'user') {
      currentAnchor = message.id;
      continue;
    }

    // 遇到 assistant + 有锚点 → 把锚点对应的步骤桶，挂到这条 assistant 上
    if (message.role === 'assistant' && currentAnchor) {
      const anchorSteps = stepsByAnchor.get(currentAnchor);
      // 一条回答只消费一次锚点：若后面还跟着 assistant 且锚点未变，说明数据异常 ——
      // 宁可不挂，也不要把同一批步骤重复显示两遍。
      currentAnchor = null; // 防止下一条 assistant 重复拿同一批步骤
      if (anchorSteps) {
        stepsByAssistantMessage.set(message.id, anchorSteps);
      }
    }
  }

  return stepsByAssistantMessage;
}
