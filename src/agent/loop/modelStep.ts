import type {
  AgentLoopDriver,
  AgentLoopEvent,
  LoopAssistantMessage,
  LoopMessage,
  LoopModelCallResult,
  LoopUserMessage,
} from '@/agent/loop/agentLoop';
import { modelOutputText } from '@/agent/loop/modelOutput';

/**
 * **一次模型步**的完整序列（主循环与兜底作答共用）：注入指令 → 开步 → 发请求 → 产出那一刻落库
 * 次序敏感：注入落在 `model_call_started` 之后、`assistant/message` 之前；库里的行与发出去的字节同一个对象。
 * 失败时先广播 `model_call_failed` 再原样抛出 —— 关步 / 关轮由 `loopLifecycle` 在异常路径兜住。
 */
export async function runModelStep(params: {
  driver: AgentLoopDriver;
  emit: (event: AgentLoopEvent) => void;
  now: () => number;
  messages: LoopMessage[];
  signal: AbortSignal;
  turn: number;
  stepIndex: number;
  /**
   * 这一步**是否声明并派发工具**（三者同进同退：声明给上游 + 派发执行 + 回填时剥掉）
   *
   * `false` ⇒ 请求体不下发 `tools`、返回的调用也不落库。回填进上下文的回答必须与
   * 「将被派发的调用」同形：**不派发的调用不能记进回答里** —— 那条 assistant 消息带着
   * `tool_calls` 落了库却没有配对的结果，装配前的配对校验（`findUnbalancedToolCall`）
   * 会命中，**整轮被丢**。兜底作答那一步（`false`）正属此类。
   */
  toolsEnabled: boolean;
  /** 本次调用**之前**注入的 user 消息（收尾作答指令）；它在该步的括号内先落库、再随上下文发出去 */
  injectedBeforeStep?: LoopUserMessage;
  /** 开步（`lifecycle.openStep`）—— 紧随 `model_call_started` 之后调 */
  onStepOpened: (stepIndex: number) => void;
  /** 汇总（`accounting.absorbModelCall`）—— 结果一到就调 */
  absorbModelCall: (result: LoopModelCallResult) => void;
}): Promise<LoopModelCallResult> {
  const {
    driver,
    emit,
    now,
    messages,
    signal,
    turn,
    stepIndex,
    toolsEnabled,
    injectedBeforeStep,
    onStepOpened,
    absorbModelCall,
  } = params;

  // 压缩的唯一钩子：裁剪 / 摘要都在这里原地改 messages；必须在注入指令之前，
  // 否则重建消息会把这一步刚注入的那条丢掉（它还没落库）
  await driver.prepareStep({ messages, turn, step: stepIndex, signal });

  // 注入的指令也是**要发出去的字节**：push 的同时落库（与回答同一个纪律）——
  // 否则下一轮装配出的历史缺这一条，前缀缓存正好从它开始整段作废
  if (injectedBeforeStep) messages.push(injectedBeforeStep);

  emit({ type: 'model_call_started', stepIndex, startedAt: now() });
  onStepOpened(stepIndex);

  if (injectedBeforeStep) {
    // ⚠️ 次序：先开步、再记注入 —— 这条指令是**本步的提示词尾巴**，所以它落在该步的
    //    `step/start` 之后、`assistant/message` 之前（与 dsh 同形：注入的 `user/message`
    //    在步的括号内）。反过来记，它就挂在上一步的号上、落在括号外。
    driver.recordInjectedUserMessage({ turn, step: stepIndex, message: injectedBeforeStep });
  }

  let result: LoopModelCallResult;
  try {
    result = await driver.callModel({ messages, signal, turn, step: stepIndex, toolsEnabled });
  } catch (error) {
    emit({ type: 'model_call_failed', stepIndex, error, finishedAt: now() });
    throw error;
  }

  absorbModelCall(result);
  emit({ type: 'model_call_settled', stepIndex, result, finishedAt: now() });

  // 把这次回答回填进上下文，并**在产出的这一刻落库**
  //
  // 记下来的就是它真实产出的形状（含 `tool_calls`）—— 2026-09-27 起不再有
  // 「步预算装不下 ⇒ 把 `tool_calls` 改写成空」那一路：工具执行不吃步号，
  // 没有「装不下」，也就不需要为了迁就预算去改写模型说过的话。
  // 唯一的例外是兜底作答那一步（`toolsEnabled === false`）：它的调用谁都不会执行，
  // 记下来就是凭空造事实，而且会让配对校验丢掉整轮。
  const assistantMessage: LoopAssistantMessage = {
    role: 'assistant',
    // `content` 只从 text 块派生 —— 思考块绝不进这里（它既不进回答正文、也不回灌给模型）
    content: modelOutputText(result.contentBlocks),
    toolCalls: toolsEnabled ? result.toolCalls : [],
  };
  messages.push(assistantMessage);
  driver.recordAssistantMessage({ turn, step: stepIndex, message: assistantMessage });

  return result;
}
