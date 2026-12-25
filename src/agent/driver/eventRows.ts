import {
  buildToolCallEvent,
  buildToolResultEvent,
  buildUserMessageEvent,
  type EventContext,
} from '@/agent/events/sessionEventBuilders';
import { createClientGeneratedId } from '@/agent/events/steps';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import type { LoopToolCall, LoopToolMessage, LoopUserMessage } from '@/agent/loop/agentLoop';

/**
 * 循环事实 → **事件行**：只留「调用点自己写不出来」的三种派生。
 * 纯转发（`step/start`、`step/end`、`tool/call`、重试两行、调用失败）已下沉回调用点；
 * 这里只剩 `marker → plugin`、`errorCode → error 身份`、中断时成对补记。不读时钟、不碰 IO。
 */

/** 中断时补记那批**没派发**的调用，写进工具结果里的那句话（我们自己的字面量） */
const SKIPPED_TOOL_RESULT_TEXT = '（本轮已停止，这次调用没有派发。）';

/** `user/message`（循环注入的指令）：`plugin` 由 `marker` 派生，id 新铸（别蹭提问那条的锚点） */
export function injectedUserMessageRow(params: {
  context: EventContext;
  message: LoopUserMessage;
}): SessionEventInput<'user/message'> {
  return buildUserMessageEvent({
    message: params.message,
    context: params.context,
    messageId: createClientGeneratedId(),
    injection: {
      plugin:
        params.message.marker === 'optimistic_end_instruction' ? 'ask-loop-wrap-up' : 'ask-loop-final-answer',
    },
  });
}

/** `tool/result`：载荷原文 + 脚注两栏（信封不落库，见 `prompt/toolResultEnvelope.ts`） */
export function toolResultRow(params: {
  context: EventContext;
  message: LoopToolMessage;
  isError: boolean;
  errorCode: string | null;
  footnote: string | null;
}): SessionEventInput<'tool/result'> {
  return buildToolResultEvent({
    message: params.message,
    context: params.context,
    isError: params.isError,
    footnote: params.footnote,
    error: params.errorCode ? { name: params.message.name, code: params.errorCode } : null,
  });
}

/** 中断时**成对**补记没派发的调用（缺配对会让整轮被配对校验丢掉，见 `agentLoop.ts` 的说明） */
export function skippedToolCallRows(params: {
  context: EventContext;
  toolCalls: readonly LoopToolCall[];
}): SessionEventInput[] {
  const rows: SessionEventInput[] = [];
  for (const call of params.toolCalls) {
    rows.push(buildToolCallEvent({ context: params.context, call }));
    rows.push(
      toolResultRow({
        context: params.context,
        message: {
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: SKIPPED_TOOL_RESULT_TEXT,
        },
        isError: true,
        errorCode: null,
        footnote: null,
      }),
    );
  }
  return rows;
}
