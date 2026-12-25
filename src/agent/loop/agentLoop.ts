import {
  DEFAULT_AGENT_STRUCTURAL_LIMITS,
  evaluateAgentLoopGuard,
  type AgentLoopGuardLimits,
  type AgentLoopStopReason,
  type AgentLoopStructuralLimits,
} from '@/agent/loop/loopGuards';
import { createLoopAccounting } from '@/agent/loop/loopAccounting';
import { createTurnLifecycle } from '@/agent/loop/loopLifecycle';
import type { ModelOutputBlock } from '@/agent/loop/modelOutput';
import { runModelStep } from '@/agent/loop/modelStep';
import { resolveTailPlan, shouldForceFinalAnswer } from '@/agent/loop/loopStopPolicy';
import { runFinalAnswerStep } from '@/agent/loop/finalAnswerStep';
import { runToolBatch } from '@/agent/loop/loopToolBatch';

/**
 * Agent 循环（公共，两路共用）
 *
 *     调模型 → 模型要求调工具 → 执行 → 回填结果 → 再调模型 …… → 模型答完
 *
 * 三条约定：
 * ① 环境与落库**全部注入**（`AgentLoopDriver`）：不碰 `fetch` / `setTimeout` / 任何 SDK —— 跑在哪儿
 *    由注入的驱动决定（自费路径那条浏览器驱动已随该路径整体删除，今天只有服务端一条）。
 * ② **步号 = 本轮模型调用次数**；工具执行不占步号，与发起它的那次调用同号。
 * ③ 轮的开在调用方（`turn/start` 与提问同批），轮的关只在这里 —— `loopLifecycle.conclude`
 *    是唯一收尾出口，四条出口（正常 / 取消 / 护栏 / 异常）都要经过它。
 *
 * 实现拆在六个模块：`loopLifecycle` 步与轮边界、`modelStep` 一次模型步、`finalAnswerStep` 兜底作答步、
 * `loopToolBatch` 一批工具、`loopAccounting` 计数、`loopStopPolicy` 停因与尾部策略；本文件只剩编排。
 * 护栏阈值见 `loopGuards`，更长的设计说明见 `docs/topics/划词问答agent/`。
 */

/** 循环内累积的一条消息（与具体厂商协议无关，由驱动翻译成线上格式） */
export type LoopMessage =
  | { role: 'system'; content: string }
  /**
   * `marker` 由循环自己打，说明这条消息为什么存在；下游靠它判定，别去比对指令文案
   *
   * `optimistic_end_instruction`：收尾步的**乐观**指令（`tools` 还声明着，只是请它别再请求）；
   * `final_answer_instruction`：兜底步的**强制**作答指令（那时 `tools` 已摘掉）。
   */
  | { role: 'user'; content: string; marker?: 'final_answer_instruction' | 'optimistic_end_instruction' }
  | { role: 'assistant'; content: string; toolCalls: LoopToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

/** 循环消息的三个具体形态（避免各处重复写 `Extract<…>`） */
export type LoopAssistantMessage = Extract<LoopMessage, { role: 'assistant' }>;
export type LoopToolMessage = Extract<LoopMessage, { role: 'tool' }>;
export type LoopUserMessage = Extract<LoopMessage, { role: 'user' }>;

/** 模型要求的一次工具调用 */
export interface LoopToolCall {
  /** 上游给的调用 ID；回填 `role: 'tool'` 消息时**必须原样带回**（上游靠它配对） */
  id: string;
  name: string;
  /** 已解析的参数；`null` = 解析失败（原因见 `parseError`，不得静默丢弃） */
  arguments: Record<string, unknown> | null;
  rawArguments: string;
  parseError: string | null;
}

/** 一次模型调用的结果（循环只依赖这个形状，不依赖任何 SDK） */
export interface LoopModelCallResult {
  /**
   * 本轮产出（思考 + 正文，**按增量到达次序**）
   *
   * 要发出去的 `content` 由它派生（`modelOutputText`），不另养一份字符串 ——
   * 两个真源迟早漂成「刷新后与流式看到的不是同一句话」。
   */
  contentBlocks: ModelOutputBlock[];
  /** 上游结束原因（已归一化）；循环**不消费它** —— 是否继续只看 `toolCalls` 是否为空 */
  finishReason: string | null;
  toolCalls: LoopToolCall[];
  inputTokens: number;
  outputTokens: number;
  /** prompt cache 命中的 token 数（上游未给时为 0）；折算费用时这部分按低价计入 */
  cachedTokens: number;
  /**
   * 思考 token 数（上游未给时为 0）—— **只作观测**：它既不进回答、也不进额度算式（账按 outputTokens 记），
   * 但费用明细与审计要它，驱动把它带进 `usage` 事件与汇总
   */
  reasoningTokens: number;
  /** 上游是否返回了权威 usage（false = token 是估算值，界面要标「≈」） */
  hasAuthoritativeUsage: boolean;
  /** 端到端耗时（毫秒） */
  latencyMs: number;
  /** 是否由用户中断（驱动从 `AbortSignal` 判定） */
  aborted: boolean;
}

/** 一次工具执行的结果 */
export interface LoopToolResult {
  toolCallId: string;
  name: string;
  /** 工具取回的**原始载荷**（不是最终进上下文的文本）；不可信信封由 `loopToolBatch` 统一加 */
  content: string;
  status: 'ok' | 'error';
  /** `status === 'error'` 时的分类码（取值见 `@/agent/tool/shared/contract.ts` 的 `TOOL_ERROR_CODE`） */
  errorCode?: string | null;
  /**
   * 我们自己的补充说明（截断提示 / 重试引导），写在不可信信封**之外**
   *
   * 只许写我们的字面量 —— 别插入外部字符串（文章标题、模型给的参数），
   * 也别把「请重新调用」这类引导塞进 `content`（那等于让载荷自己废掉围栏的不可信声明）。
   */
  footnote?: string | null;
  /** 工具耗时（毫秒） */
  latencyMs?: number | null;
}

/** 循环需要的外部能力，全部注入（写法上分「怎么调」与「怎么记」两组） */
export interface AgentLoopDriver {
  /**
   * 调一次模型；`messages` 是本轮至今累积的完整对话（含工具结果回填）
   *
   * 「不许再用工具」有两种表达，都由循环编排：**常态**写在消息尾部（`OPTIMISTIC_END_INSTRUCTION`），
   * **兜底**靠 `toolsEnabled: false` 摘掉 `tools`。实现方照发上下文即可，
   * 别翻成请求体里的 `tool_choice`（缓存原因：上游前缀缓存要求请求体稳定）。
   */
  callModel(params: {
    messages: LoopMessage[];
    signal: AbortSignal;
    /** 第几轮（调用方从会话日志算出后原样传下来） */
    turn: number;
    /** 步号 = 本轮第几次模型调用 */
    step: number;
    /** 这一步是否声明工具（`false` ⇒ 请求体不带 `tools`） */
    toolsEnabled: boolean;
  }): Promise<LoopModelCallResult>;
  /**
   * 一次模型调用**之前**（`model_call_started` 尚未发出）：压缩的唯一钩子
   *
   * 实现方可以**原地**改 `messages`（裁剪 / 摘要）：此时 `step/start` 还没开，新写的行自然排在它之前。
   * 不抛非中断错误 —— 压缩失败只降级，不许挡住这一步。
   */
  prepareStep(params: { messages: LoopMessage[]; turn: number; step: number; signal: AbortSignal }): Promise<void>;

  /** 执行一次工具调用；失败**不抛异常**，返回 `status: 'error'` 让模型换个做法 */
  executeTool(params: {
    toolCall: LoopToolCall;
    signal: AbortSignal;
    turn: number;
    step: number;
  }): Promise<LoopToolResult>;
  /** 一次模型步的产出：在它被推进上下文的那一刻调；传的就是要发出去的那条消息本身 */
  recordAssistantMessage(params: { turn: number; step: number; message: LoopAssistantMessage }): void;
  /** 循环注入的 user 消息（目前只有强制收尾指令）；它同样要发出去，落库与发送同一份字节 */
  recordInjectedUserMessage(params: { turn: number; step: number; message: LoopUserMessage }): void;
  /**
   * 一次工具的结果：结果就绪即调。传的是**载荷原文**那条（信封只走线上、绝不落库 —— 它的定界符由
   * 调用 ID 派生，落库等于把围栏规则交给不可信内容的作者）；`footnote` 与载荷**分栏**存。
   */
  recordToolResult(params: {
    turn: number;
    step: number;
    message: LoopToolMessage;
    /** 我们自己的补充说明（截断提示 / 重试引导）；没有给 null */
    footnote: string | null;
    isError: boolean;
    /** 失败分类码，成功给 null；工具步没有自己的 `step/end` 行，这是它唯一的去处 */
    errorCode: string | null;
  }): void;
  /** 取消后**没派发**的调用：补一对 `tool/call` + `tool/result`，让批次闭合（补记的后果见下） */
  recordSkippedToolCalls(params: { turn: number; step: number; toolCalls: readonly LoopToolCall[] }): void;
  /** 关轮：写 `turn/end`（含轮级细码）与护栏提示行，并等日志队列刷干 */
  endTurn(params: {
    turn: number;
    reason: AgentLoopStopReason | 'error';
    /** 轮级细码（护栏的精确原因 / 上游失败类别）；正常收尾给 null */
    errorCode: string | null;
    /** 必须展示给用户的一句话（护栏停下时非空）；正常收尾与用户中断给 null */
    stopMessage: string | null;
  }): Promise<void>;
  /** 当前时间戳（毫秒）—— 注入时钟，保证时序判定可复现 */
  now(): number;
}

/**
 * 循环对外广播的事件（轨迹的唯一来源）
 *
 * 事件里只出现 `stepIndex`（数字），不出现 ID —— 步 ID 由驱动自己映射。
 * `step_finished` 是这一步的收尾：发出时它的事实（回答、每次工具调用与结果）已全部交给驱动，
 * 所以驱动可以放心把它写成该步的最后一条事件行。
 */
export type AgentLoopEvent =
  | { type: 'model_call_started'; stepIndex: number; startedAt: number }
  | { type: 'model_call_settled'; stepIndex: number; result: LoopModelCallResult; finishedAt: number }
  | { type: 'model_call_failed'; stepIndex: number; error: unknown; finishedAt: number }
  /** 一次工具执行开始；`stepIndex` 是**发起它的那次模型调用**的步号 */
  | { type: 'tool_started'; stepIndex: number; toolCall: LoopToolCall; startedAt: number }
  | {
      type: 'tool_settled';
      stepIndex: number;
      toolCall: LoopToolCall;
      result: LoopToolResult;
      finishedAt: number;
    }
  /** 一步结束：驱动据此写 `step/end`（该步最后一条）；「有 start 没 end」= 这步没跑完 */
  | { type: 'step_finished'; stepIndex: number; finishedAt: number }
  /**
   * 收尾步**违规**：在「请直接作答」的指令下，模型仍然请求了工具（那一刻 `tools` 还声明着）
   *
   * 只给埋点用（log-only，**绝不可写成 surface 事件**）：它是「乐观收尾还值不值得」的唯一来源。
   */
  | { type: 'final_answer_violated'; stepIndex: number; toolCallCount: number }
  | { type: 'stopped'; reason: AgentLoopStopReason; stepIndex: number; finishedAt: number };

/** 一次 run 的最终结论 */
export interface AgentLoopOutcome {
  /** 最后一次模型调用的结果（计费与助手消息归档都以它为准）；一次都没调成功时为 null */
  finalResult: LoopModelCallResult | null;
  stopReason: AgentLoopStopReason;
  /** 面向用户的停止说明（护栏触发时非空，**必须展示**）；正常收尾与用户中断为 null */
  stopMessage: string | null;
  modelCallCount: number;
  toolCallCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  /** 全部模型调用的缓存命中数合计（与上面两个汇总同源，供计费使用） */
  totalCachedTokens: number;
  /** 本轮是否有任意一次调用的 usage 是估算值（有任意一次，汇总就不再权威，界面标「≈」） */
  anyEstimatedUsage: boolean;
  elapsedMs: number;
}

export interface RunAgentLoopParams {
  driver: AgentLoopDriver;
  /** 第几轮（**由调用方从会话日志算出**：`turns.length + 1`；错一次，整段历史的分组都会串轮） */
  turn: number;
  /** 起始消息（system + 历史 + 本轮提问），循环会往里追加 assistant / tool 消息 */
  messages: LoopMessage[];
  signal: AbortSignal;
  /** 本轮的 token 预算（输入 + 输出累计）；`null` = 不设。**必填**：预算属于路径策略，内核不拍数字 */
  tokenBudget: number | null;
  /** 覆盖结构护栏默认值（不传即用 `DEFAULT_AGENT_STRUCTURAL_LIMITS`） */
  limits?: Partial<AgentLoopStructuralLimits>;
  /** 每个事件都会回调一次（驱动据此落轨迹） */
  onEvent?: (event: AgentLoopEvent) => void;
}

/**
 * **乐观收尾步**（尾部倒数第二步）对模型说的那句话
 *
 * 说的是**真话**：这一步 `tools` 还声明着，所以说「请别调用」而不是「工具已不可用」。
 * 它只追加在消息**尾部**（前缀延长）⇒ 前缀缓存照常命中；说假话等于赌模型更信文字、不信结构。
 * 带「本轮」限定：它会落成 `user/message` 并回放进下一轮历史，不带作用域会污染下一轮
 * （下一轮工具明明可用、历史却说不可用，模型就不敢取资料了）。
 */
export const OPTIMISTIC_END_INSTRUCTION =
  '（本轮的资料已经够用了。请直接用上面已获得的信息作答，不要调用工具；' +
  '凡是没有读到、或未能核实的内容，请在回答里明确说明，不要推测。）';

/**
 * **兜底作答步**（最后一步）对模型说的那句话 —— 收尾步违规后，或预算用尽时
 *
 * 三件事缺一不可：工具已不可用（别再请求）、只用已获得的信息作答、没读到的要说明 ——
 * 少说第三件，模型就会把没读到的内容编出来。
 * 「工具已不可用」在这里是**真话**：这一步 `toolsEnabled: false`，请求里根本没有 `tools`。
 */
export const FINAL_ANSWER_INSTRUCTION =
  '（本轮的工具调用步数已用完，工具已不可用。请只根据上面已经获得的信息作答；' +
  '凡是没有读到、或未能核实的内容，请在回答里明确说明，不要推测。）';

/**
 * 跑【一次】 Agent 循环 —— 只做编排：常态步 `runModelStep` / `runToolBatch`，尾部两步 `resolveTailPlan` +
 * `runFinalAnswerStep`，步与轮边界 `loopLifecycle`。两处易错：**中断**只在每个新步骤前查一次（切后续
 * 步骤，已生成内容照常归档）；**出错**先广播 `model_call_failed` 再原样抛出，关步关轮由 `loopLifecycle` 兜住。
 */
export async function runAgentLoop(params: RunAgentLoopParams): Promise<AgentLoopOutcome> {
  // 结构护栏取共用默认 + 调用方覆盖；预算护栏只认调用方给的值（null = 不设）
  const limits: AgentLoopGuardLimits = {
    ...DEFAULT_AGENT_STRUCTURAL_LIMITS,
    ...params.limits,
    maxTotalTokens: params.tokenBudget,
  };
  const { driver, signal } = params;

  /** 事件的唯一广播点（驱动据此落轨迹）；这里**不留存**事件副本，要留由消费方自己在 `onEvent` 里收 */
  const emit = (event: AgentLoopEvent): void => {
    params.onEvent?.(event);
  };

  const startedAt = driver.now();
  const messages: LoopMessage[] = [...params.messages];

  /** 计数器与用量汇总 */
  const accounting = createLoopAccounting();

  /** 步与轮的边界；两个方法都是箭头闭包，所以可以直接当回调传下去 */
  const lifecycle = createTurnLifecycle({
    driver,
    turn: params.turn,
    accounting,
    emit,
    now: () => driver.now(),
    startedAt,
  });

  /** 步号 = 本轮的模型调用次数（工具执行与它同号） */
  let stepIndex = 0;

  /**
   * 补记这批**没派发**的调用
   *
   * 不补的后果是硬的：那条 assistant 消息带着这批 `tool_calls` 已经落库，结果缺配对 ⇒
   * 装配前的配对校验命中 ⇒ **整轮被丢**。只有已经进了日志的调用才补（没进日志的补了就是造假账）。
   */
  const recordSkippedToolCalls = (parentStepIndex: number, toolCalls: readonly LoopToolCall[]): void => {
    if (toolCalls.length === 0) return;
    driver.recordSkippedToolCalls({ turn: params.turn, step: parentStepIndex, toolCalls });
  };

  /** 兜底作答步的入参（三个入口共用：护栏 / 步数用尽 / 收尾步违规）；`usedSteps` 取**当下**的步号 */
  const finalAnswerParams = (reason: AgentLoopStopReason) => ({
    driver,
    emit,
    now: () => driver.now(),
    messages,
    signal,
    turn: params.turn,
    usedSteps: stepIndex,
    maxTotalSteps: limits.maxTotalSteps,
    reason,
    // 注入的指令也是要发出去的字节：push 的同时落库（落库与发送同一份）
    injectedBeforeStep: {
      role: 'user' as const,
      content: FINAL_ANSWER_INSTRUCTION,
      marker: 'final_answer_instruction' as const,
    },
    lifecycle,
    accounting,
  });

  try {
    while (true) {
      // ① 每个新步骤之前都查一次中断：切断的是后续步骤，不只是当前那次请求
      if (signal.aborted) return await lifecycle.conclude('aborted');

      // ② 护栏（步数 / token / 墙钟 / 连续失败）
      const usage = accounting.toUsage(stepIndex, driver.now() - startedAt);
      const guardReason = evaluateAgentLoopGuard(usage, limits);
      if (guardReason) {
        // 工具连续失败时上下文里多半已有可用信息，只要还留得下一步就先要一份作答再收尾
        if (shouldForceFinalAnswer(guardReason, usage, limits)) {
          return await runFinalAnswerStep(finalAnswerParams(guardReason));
        }
        return await lifecycle.conclude(guardReason);
      }

      // ③ 尾部两步的形态由**策略**给（`resolveTailPlan`，见 `loopStopPolicy`）：倒数第二步乐观收尾
      //    （tools 区不动，只在消息尾部追一句）、最后一步兜底作答（摘掉 `tools`）
      const tailPlan = resolveTailPlan(limits.maxTotalSteps - stepIndex);
      if (tailPlan === 'final_answer') {
        return await runFinalAnswerStep(finalAnswerParams('max_total_steps'));
      }

      stepIndex += 1;
      const modelStepIndex = stepIndex;
      const result = await runModelStep({
        driver,
        emit,
        now: () => driver.now(),
        messages,
        signal,
        turn: params.turn,
        stepIndex: modelStepIndex,
        toolsEnabled: true,
        // 收尾指令也是要发出去的字节：push 的同时落库（落库与发送同一份）
        injectedBeforeStep:
          tailPlan === 'optimistic_end'
            ? { role: 'user', content: OPTIMISTIC_END_INSTRUCTION, marker: 'optimistic_end_instruction' }
            : undefined,
        onStepOpened: lifecycle.openStep,
        absorbModelCall: accounting.absorbModelCall,
      });

      // ④ 中断：这批调用已经随回答落库，必须补记闭合
      if (result.aborted) {
        recordSkippedToolCalls(modelStepIndex, result.toolCalls);
        return await lifecycle.conclude('aborted');
      }

      // ⑤ 没有工具调用 = 模型答完了
      if (result.toolCalls.length === 0) return await lifecycle.conclude('completed');

      // ⑥ 整批执行这一步请求的工具（步号仍是发起它们的那次调用）
      const batch = await runToolBatch({
        driver,
        emit,
        now: () => driver.now(),
        messages,
        signal,
        turn: params.turn,
        stepIndex: modelStepIndex,
        toolCalls: result.toolCalls,
        accounting,
      });
      if (batch.aborted) {
        recordSkippedToolCalls(modelStepIndex, batch.undispatched);
        return await lifecycle.conclude('aborted');
      }
      // 这一步的事实全部交出去了：关步，让 `step/end` 成为它的最后一条
      lifecycle.closeStepOnce();

      // ⑦ 收尾步**违规**（指令说了别调工具、它还是调了）：常态分支落空 ⇒ 进兜底分支。
      //    判据是 `toolCalls` 非空，**不是**正文为空 —— 正文非空 + 夹带调用那种更隐蔽，同样要兜。
      //    那批调用已经在上面执行过（定死），历史成对、还能喂给兜底步作答。
      if (tailPlan === 'optimistic_end') {
        emit({
          type: 'final_answer_violated',
          stepIndex: modelStepIndex,
          toolCallCount: result.toolCalls.length,
        });
        return await runFinalAnswerStep(finalAnswerParams('max_total_steps'));
      }
      // 回到循环顶部：护栏在此拦住「用量超限」与「连续失败」
    }
  } catch (error) {
    // 先关步、再关轮，然后把异常原样抛出（调用方的报错处理一行都不用改）
    await lifecycle.failTurnWithError();
    throw error;
  }
}
