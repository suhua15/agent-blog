import { wrapToolResultPayload } from '@/agent/prompt/toolResultEnvelope';
import type { LoopAccounting } from '@/agent/loop/loopAccounting';
import type { AgentLoopDriver, AgentLoopEvent, LoopMessage, LoopToolCall } from '@/agent/loop/agentLoop';

/** 一批工具执行的结论 */
export interface ToolBatchOutcome {
  /** 用户中断导致这一批没跑完（调用方据此补记未派发的那批，再收尾） */
  aborted: boolean;
  /** 中断时**没有派发**的调用（含被中断打断的那一条本身）；没中断时为空数组 */
  undispatched: readonly LoopToolCall[];
}

/**
 * 一步里请求的**整批**工具执行
 *
 * 【步号】工具执行**不占自己的步号**（2026-09-27 起与 dsh 同形）：`stepIndex` 是发起它们的
 * **那次模型调用**的步号。所以这一步的全部事实（回答、每次调用与结果）同号，
 * 先后靠事件顺序表达。
 *
 * 【模型可见的措辞与不可信围栏只在这里拼一次】工具交回的是载荷（`content`）与我们自己的
 * 说明（`footnote`）：信封由 `wrapToolResultPayload` 统一加，定界符取本次工具调用 ID ——
 * 载荷内容无从得知它，因此无法提前闭合围栏。而落库那份是**载荷原文 + 脚注**（信封只在发送
 * 那一刻拼，绝不落库，理由见 `toolResultEnvelope.ts`）。放在这里而不是各工具内部，是因为
 * **这是所有工具唯一的回填出口**：新增工具不可能忘掉它。
 * 抬头里刻意不带工具名：名字是模型给的字符串，而围栏之外只许出现我们自己的字面量；
 * 这次调用是哪一个工具，协议字段 `toolCallId` 已经唯一标识，模型自己对得上。
 *
 * 【中断】批次**中途**被打断时，中断点之后（含当前这一条）的调用一律不派发 ——
 * 那条 assistant 消息带着这批 `tool_calls` 已经落了库，所以调用方必须补一对「未派发」的
 * `tool/call` + `tool/result` 把批次闭合；本函数只负责**如实报告是哪几条**，
 * 怎么记（以及随后怎么收尾）属于轮的纪律域。
 */
export async function runToolBatch(params: {
  driver: AgentLoopDriver;
  emit: (event: AgentLoopEvent) => void;
  now: () => number;
  messages: LoopMessage[];
  signal: AbortSignal;
  turn: number;
  /** 发起这批调用的那次模型调用的步号（工具不占新步号） */
  stepIndex: number;
  toolCalls: readonly LoopToolCall[];
  accounting: LoopAccounting;
}): Promise<ToolBatchOutcome> {
  const { driver, emit, now, messages, signal, turn, stepIndex, toolCalls, accounting } = params;

  for (let callIndex = 0; callIndex < toolCalls.length; callIndex += 1) {
    const toolCall = toolCalls[callIndex];
    if (signal.aborted) {
      // 剩下的（含当前这一条）没派发：那批调用已经随回答进了 surface，
      // 必须补一对「未派发」的调用/结果把批次闭合 —— 否则整轮会被配对校验丢掉
      return { aborted: true, undispatched: toolCalls.slice(callIndex) };
    }

    emit({ type: 'tool_started', stepIndex, toolCall, startedAt: now() });

    const toolResult = await driver.executeTool({ toolCall, signal, turn, step: stepIndex });

    emit({ type: 'tool_settled', stepIndex, toolCall, result: toolResult, finishedAt: now() });

    accounting.noteToolSettled({
      status: toolResult.status === 'ok' ? 'ok' : 'error',
      errorCode: toolResult.errorCode ?? null,
      failureKey: toolResult.status === 'error' ? `${toolCall.name}:${toolCall.arguments}` : null,
    });

    // 回填给模型的**带信封**那条（措辞与围栏只在这里拼一次，见本函数头注释）
    messages.push({
      role: 'tool',
      toolCallId: toolCall.id,
      name: toolCall.name,
      content: wrapToolResultPayload(toolResult.content, {
        delimiterSeed: toolCall.id,
        footnote: toolResult.footnote,
      }),
    });
    // 落库那条是**载荷原文 + 脚注**（两栏）：信封绝不落库，线上与回放那一刻才现封
    driver.recordToolResult({
      turn,
      step: stepIndex,
      message: {
        role: 'tool',
        toolCallId: toolCall.id,
        name: toolCall.name,
        content: toolResult.content,
      },
      footnote: toolResult.footnote ?? null,
      isError: toolResult.status !== 'ok',
      // 失败分类码落 `tool/result`（工具执行没有自己的 `step/end` 行了，见驱动接口注释）
      errorCode: toolResult.status === 'ok' ? null : (toolResult.errorCode ?? null),
    });
  }

  return { aborted: false, undispatched: [] };
}
