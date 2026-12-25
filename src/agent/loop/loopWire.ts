import { createClientGeneratedId } from '@/agent/events/steps';
import type { LoopMessage, LoopToolCall } from '@/agent/loop/agentLoop';

/**
 * 循环消息 ↔ 上游线上格式的**形状翻译**（循环驱动的唯一翻译处）
 *
 * 「落库一份、发送一份」靠同一条 `LoopMessage`：事件行走 `toEventMessage`，请求体走本模块。
 * ⚠️ 零依赖，不得 import `prisma` / `next/server`（探针要能直接调它逐字节比对）。
 */

/**
 * 批量翻译（请求体与事件行因此由构造保证同源）；导出给探针逐字节比对
 *
 * 两处最易错：`arguments` 必须是**原始 JSON 串**（传对象会被上游拒绝）；`tool` 消息必须带
 * `tool_call_id`，且与当初 `assistant.tool_calls[].id` 严格一致 —— 多数上游靠它配对。
 */
export function toWireMessages(messages: LoopMessage[]): Array<Record<string, unknown>> {
  return messages.map((message) => {
    if (message.role === 'assistant') {
      const wire: Record<string, unknown> = { role: 'assistant', content: message.content };
      if (message.toolCalls.length > 0) {
        wire.tool_calls = message.toolCalls.map((toolCall) => ({
          id: toolCall.id,
          type: 'function',
          function: { name: toolCall.name, arguments: toolCall.rawArguments || '{}' },
        }));
      }
      return wire;
    }

    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    }

    return { role: message.role, content: message.content };
  });
}

/**
 * 把解析器给出的工具调用转成循环的入参
 *
 * ⚠️ 上游**不保证**给出 `id`（部分网关会省略）：缺了它，回填的 `role:'tool'` 消息就没有
 * `tool_call_id` 可配，下一次请求会被上游直接拒绝 —— 所以这里必须补一个。
 */
export function toLoopToolCall(call: {
  id: string;
  name: string;
  arguments: Record<string, unknown> | null;
  parseError: string | null;
  rawArguments: string;
}): LoopToolCall {
  return {
    id: call.id || createClientGeneratedId(),
    name: call.name,
    arguments: call.arguments,
    rawArguments: call.rawArguments,
    parseError: call.parseError,
  };
}
