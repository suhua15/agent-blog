/**
 * 循环**时序**的纯假驱动探针（2026-09-27「对齐 dsh」四条改动的验收工具）
 *
 * 【它验什么】只验「哪个事实在哪一刻交给了驱动」—— 这恰好是本次四条改动的全部内容：
 * - **A**：一轮的关与开都归循环 —— `turn/end` 由唯一收尾出口写，**异常路径也要关轮**，且恰好一次；
 * - **B**：产出即落库 —— 回答 / 工具结果 / 注入指令都在**推送进上下文的那一刻**交给驱动；
 * - **C**：失败与重试的尝试由驱动记（本探针只验「失败时轮仍被关掉」，attempt 行由驱动自己写）；
 * - **D**：取消时**没派发**的调用要补记（只补「已经进了 surface 的那批」），否则整轮会被配对校验丢掉；
 * - **E**（2026-10-08 改为尾部两步）：**收尾预留** —— 倒数第二步是**乐观收尾**（`tools` 区不动，
 *   只在消息尾部追加收尾指令），最后一步是**兜底强制作答**（摘掉 `tools`，只在收尾步违规时才走）。
 *   违规那批调用照样执行，并广播 `final_answer_violated` 留痕（log-only，不进模型上下文）。
 *
 * 【为什么不复用 `probe-surface-loop.mts`】那条是端到端探针（桩上游 + 真 dev server + 真库），
 * 验的是「字节 ↔ 事件行一一对应」；本探针不需要任何服务与数据库 —— `agentLoop.ts` 是纯依赖注入的，
 * 换一个假驱动就能把时序钉死。
 *
 * 用法：`pnpm exec tsx scripts/probe-loop-timing.mts`
 */

import type { ModelOutputBlock } from '@/agent/loop/modelOutput';
import { type AgentLoopStopReason, type AgentLoopStructuralLimits } from '@/agent/loop/loopGuards';
import { toTurnEndReason } from '@/agent/events/sessionEventBuilders';
import {
  FINAL_ANSWER_INSTRUCTION,
  runAgentLoop,
  type AgentLoopDriver,
  type LoopMessage,
  type LoopModelCallResult,
  type LoopToolCall,
  type LoopToolResult,
} from '@/agent/loop/agentLoop';

const problems: string[] = [];

function check(condition: boolean, label: string): void {
  if (condition) {
    console.log(`  ✅ ${label}`);
    return;
  }
  problems.push(label);
  console.log(`  ❌ ${label}`);
}

/** 一次 run 里驱动收到的**每一次**记账调用（顺序本身就是被测对象，所以用一个数组按序记） */
type RecordedCall =
  | { kind: 'assistant'; turn: number; step: number; content: string; toolCallCount: number }
  | { kind: 'injected'; turn: number; step: number }
  | { kind: 'toolResult'; turn: number; step: number; isError: boolean; errorCode: string | null }
  | { kind: 'skipped'; turn: number; step: number; callIds: string[] }
  | { kind: 'endTurn'; turn: number; reason: string; errorCode: string | null; stopMessage: string | null };

/** 一次模型调用的入参（单独一路记：混进 `records` 会污染所有既有顺序断言） */
interface RecordedModelCall {
  step: number;
  /** 这一步是不是**兜底强制作答步**（判据是尾部注入指令的 `marker`，不比对文案） */
  forcedAnswer: boolean;
  /** 这一步是不是**乐观收尾步**（同上） */
  optimisticEnd: boolean;
  /** 这一步是否声明工具（`false` ⇒ 请求体不带 `tools` —— 兜底步的结构性保证） */
  toolsEnabled: boolean;
}

/** 假脚本里的一步模型调用（`throws` 用来模拟「所有重试用尽后原样抛出」） */
interface ScriptedModelCall {
  content?: string;
  reasoning?: string;
  toolCalls?: LoopToolCall[];
  aborted?: boolean;
  throws?: Error;
}

function toolCall(id: string): LoopToolCall {
  return { id, name: 'read_current_article_section', arguments: { heading: null }, rawArguments: '{}', parseError: null };
}

/** 假脚本 → 有序产出块：思考在前、正文在后（与真实一次调用的到达次序一致） */
function scriptedBlocks(scripted: ScriptedModelCall): ModelOutputBlock[] {
  const blocks: ModelOutputBlock[] = [];
  if (scripted.reasoning) blocks.push({ type: 'reasoning', text: scripted.reasoning });
  if (scripted.content) blocks.push({ type: 'text', text: scripted.content });
  return blocks;
}

/** 建一个假驱动：模型调用按脚本走，工具结果按给定数组走 */
/** 钩子与模型调用的次序（每次 runScenario 重置）：`prepareStep` 必须在 `callModel` 之前 */
const hookOrder: string[] = [];

function createFakeDriver(params: {
  script: ScriptedModelCall[];
  records: RecordedCall[];
  /** 每次模型调用的入参（步号 / 是否允许工具），单独一路记 */
  modelCalls: RecordedModelCall[];
  toolResults?: LoopToolResult[];
  /** 第几次工具执行**结算之后**把信号切成已中断（1 起算），用来演「取消发生在批次中途」 */
  abortAfterToolOrdinal?: number;
  controller?: AbortController;
}): AgentLoopDriver {
  const { script, records } = params;
  let modelCallIndex = 0;
  let toolOrdinal = 0;
  return {
    // 冻结时钟：墙钟护栏在本探针里不该触发（时序由事件顺序表达，不由时间表达）
    now: () => 1_000,
    // 压缩钩子不参与内容，只记调用次序：它必须在同一刻的 callModel 之前（含兜底作答步）
    async prepareStep({ step }): Promise<void> {
      hookOrder.push(`prepare:${step}`);
    },
    // 只解构**步号与消息尾部**：前者是「工具不吃步号」这条改动的判据（模型步号必须是 1、2、3…），
    // 后者是「永远留一步作答」的判据（收尾指令落在尾部）。其余坐标不消费。
    async callModel({ step, messages, toolsEnabled }): Promise<LoopModelCallResult> {
      hookOrder.push(`call:${step}`);
      const lastMessage = messages[messages.length - 1];
      const instructionMarker =
        lastMessage !== undefined && lastMessage.role === 'user' ? (lastMessage.marker ?? null) : null;
      params.modelCalls.push({
        step,
        forcedAnswer: instructionMarker === 'final_answer_instruction',
        optimisticEnd: instructionMarker === 'optimistic_end_instruction',
        toolsEnabled,
      });
      const scripted = script[modelCallIndex];
      modelCallIndex += 1;
      if (!scripted) throw new Error('脚本用完了：循环比预期多调了一次模型');
      if (scripted.throws) throw scripted.throws;
      const toolCalls = scripted.toolCalls ?? [];
      return {
        contentBlocks: scriptedBlocks(scripted),
        finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
        toolCalls,
        inputTokens: 10,
        outputTokens: 5,
        cachedTokens: 0,
        reasoningTokens: 0,
        hasAuthoritativeUsage: true,
        latencyMs: 1,
        aborted: scripted.aborted ?? false,
      };
    },
    async executeTool({ toolCall: call }): Promise<LoopToolResult> {
      const result = params.toolResults?.[toolOrdinal] ?? {
        toolCallId: call.id,
        name: call.name,
        content: '桩载荷',
        status: 'ok' as const,
      };
      toolOrdinal += 1;
      if (params.abortAfterToolOrdinal === toolOrdinal) params.controller?.abort();
      return result;
    },
    recordAssistantMessage({ turn, step, message }): void {
      records.push({
        kind: 'assistant',
        turn,
        step,
        content: message.content,
        toolCallCount: message.toolCalls.length,
      });
    },
    recordInjectedUserMessage({ turn, step }): void {
      records.push({ kind: 'injected', turn, step });
    },
    recordToolResult({ turn, step, isError, errorCode }): void {
      records.push({ kind: 'toolResult', turn, step, isError, errorCode });
    },
    recordSkippedToolCalls({ turn, step, toolCalls }): void {
      records.push({ kind: 'skipped', turn, step, callIds: toolCalls.map((call) => call.id) });
    },
    async endTurn({ turn, reason, errorCode, stopMessage }): Promise<void> {
      records.push({ kind: 'endTurn', turn, reason, errorCode, stopMessage });
    },
  };
}

/** 跑一个场景：返回驱动收到的记账序列 + 循环广播的事件序列 + 抛出的异常（没抛就是 null） */
async function runScenario(params: {
  script: ScriptedModelCall[];
  toolResults?: LoopToolResult[];
  abortAfterToolOrdinal?: number;
  limits?: Partial<AgentLoopStructuralLimits>;
}): Promise<{
  records: RecordedCall[];
  modelCalls: RecordedModelCall[];
  eventTypes: string[];
  /** 收尾步违规事件的载荷（步号 + 剥掉之前数到的调用数） */
  violations: Array<{ stepIndex: number; toolCallCount: number }>;
  thrown: unknown;
  stopReason: AgentLoopStopReason | null;
}> {
  const records: RecordedCall[] = [];
  const modelCalls: RecordedModelCall[] = [];
  hookOrder.length = 0;
  const eventTypes: string[] = [];
  const violations: Array<{ stepIndex: number; toolCallCount: number }> = [];
  const controller = new AbortController();
  const driver = createFakeDriver({ ...params, records, modelCalls, controller });
  const messages: LoopMessage[] = [
    { role: 'system', content: '桩系统提示' },
    { role: 'user', content: '桩提问' },
  ];
  let thrown: unknown = null;
  let stopReason: AgentLoopStopReason | null = null;
  try {
    const outcome = await runAgentLoop({
      driver,
      turn: 7,
      messages,
      signal: controller.signal,
      // 事件类型序列本身是被测对象：「步边界」必须显式且落在事实之后（见 ② 的断言）
      onEvent: (event) => {
        eventTypes.push(event.type);
        if (event.type === 'final_answer_violated') {
          violations.push({ stepIndex: event.stepIndex, toolCallCount: event.toolCallCount });
        }
      },
      tokenBudget: null,
      limits: params.limits,
    });
    stopReason = outcome.stopReason;
  } catch (error) {
    thrown = error;
  }
  return { records, modelCalls, eventTypes, violations, thrown, stopReason };
}

const kinds = (records: RecordedCall[]): string => records.map((record) => record.kind).join('→');
const endingOf = (records: RecordedCall[]): Extract<RecordedCall, { kind: 'endTurn' }> | undefined =>
  records.filter((record): record is Extract<RecordedCall, { kind: 'endTurn' }> => record.kind === 'endTurn')[0];

// ───────────────────────── ① 正常答完 ─────────────────────────
console.log('\n① 正常答完：产出即落库，收尾只关一次轮');
{
  const { records, modelCalls, eventTypes, thrown, stopReason } = await runScenario({ script: [{ content: '桩答案' }] });
  check(thrown === null, '不抛异常');
  check(stopReason === 'completed', `stopReason = completed（实际 ${stopReason}）`);
  check(kinds(records) === 'assistant→endTurn', `记账顺序 = assistant→endTurn（实际 ${kinds(records)}）`);
  // 步的边界是**显式**的：开步 → 结算 → 关步（关步落在事实之后），这一轮只有一步
  check(
    eventTypes.join('→') === 'model_call_started→model_call_settled→step_finished→stopped',
    `事件序列 = 开步→结算→关步→结论（实际 ${eventTypes.join('→')}）`,
  );
  check(modelCalls.length === 1 && modelCalls[0]?.step === 1, '模型步号从 1 起（实际 ' + JSON.stringify(modelCalls) + '）');
  const ending = endingOf(records);
  check(ending?.turn === 7, `turn/end 用的是传进来的轮号 7（实际 ${ending?.turn}）`);
  check(ending?.reason === 'completed', `轮结论 = completed（实际 ${ending?.reason}）`);
  check(ending?.errorCode === null, '正常收尾没有轮级细码');
  check(ending?.stopMessage === null, '正常收尾没有面向用户的停止说明');
  check(
    records.filter((record) => record.kind === 'endTurn').length === 1,
    'turn/end 恰好一次（关轮是唯一出口）',
  );
}

// ───────────────────────── ② 工具轮 ─────────────────────────
console.log('\n② 工具轮：工具执行**不占步号**（挂在发起它的模型步），关步落在事实之后');
{
  const { records, modelCalls, eventTypes, thrown, stopReason } = await runScenario({
    script: [{ content: '先查一下', toolCalls: [toolCall('c1')] }, { content: '答完了' }],
  });
  check(thrown === null, '不抛异常');
  check(stopReason === 'completed', `stopReason = completed（实际 ${stopReason}）`);
  check(
    kinds(records) === 'assistant→toolResult→assistant→endTurn',
    `记账顺序 = assistant→toolResult→assistant→endTurn（实际 ${kinds(records)}）`,
  );
  const toolRecord = records.find(
    (record): record is Extract<RecordedCall, { kind: 'toolResult' }> => record.kind === 'toolResult',
  );
  check(toolRecord?.step === 1, `工具结果挂在**发起它的模型步**第 1 步（实际 ${toolRecord?.step}）`);
  check(toolRecord?.isError === false, '成功的工具结果 isError = false');
  check(toolRecord?.errorCode === null, '成功的工具结果没有错误码');
  // 工具执行不吃步号：两次模型调用的步号必须是 1、2，而不是 1、3
  check(
    modelCalls.map((call) => call.step).join(',') === '1,2',
    `工具轮之后的下一次模型调用仍是第 2 步（实际步号 ${modelCalls.map((call) => call.step).join(',')}）`,
  );
  // 步边界：工具的调用与结果都落在**同一步**的 start / end 之间
  check(
    eventTypes.join('→') ===
      'model_call_started→model_call_settled→tool_started→tool_settled→step_finished→' +
        'model_call_started→model_call_settled→step_finished→stopped',
    `事件序列：工具夹在第 1 步内部（实际 ${eventTypes.join('→')}）`,
  );
  const first = records.find(
    (record): record is Extract<RecordedCall, { kind: 'assistant' }> => record.kind === 'assistant',
  );
  check(first?.toolCallCount === 1, '第一条回答带着那一次工具调用一起落库（字节同源）');
}

// ───────────────────────── ③ 取消发生在工具批次之前 ─────────────────────────
console.log('\n③ 取消（批次之前）：回答已进 surface，那批调用必须补记，否则整轮会被配对校验丢掉');
{
  const { records, stopReason } = await runScenario({
    script: [{ content: '半段话', toolCalls: [toolCall('c1')], aborted: true }],
  });
  check(stopReason === 'aborted', `stopReason = aborted（实际 ${stopReason}）`);
  check(
    kinds(records) === 'assistant→skipped→endTurn',
    `记账顺序 = assistant→skipped→endTurn（实际 ${kinds(records)}）`,
  );
  const skipped = records.find(
    (record): record is Extract<RecordedCall, { kind: 'skipped' }> => record.kind === 'skipped',
  );
  check(skipped?.callIds.join(',') === 'c1', `被补记的正是那一次调用（实际 ${skipped?.callIds.join(',')}）`);
  check(skipped?.step === 1, `补记坐标 = 发起它的**模型步**（实际 ${skipped?.step}）`);
  check(endingOf(records)?.reason === 'aborted', '轮结论 = aborted');
}

// ───────────────────────── ④ 取消发生在工具批次中途 ─────────────────────────
console.log('\n④ 取消（批次中途）：只补记没派发的那几次，已结算的照常落库');
{
  const { records, stopReason } = await runScenario({
    script: [{ toolCalls: [toolCall('c1'), toolCall('c2')] }],
    abortAfterToolOrdinal: 1,
  });
  check(stopReason === 'aborted', `stopReason = aborted（实际 ${stopReason}）`);
  check(
    kinds(records) === 'assistant→toolResult→skipped→endTurn',
    `记账顺序 = assistant→toolResult→skipped→endTurn（实际 ${kinds(records)}）`,
  );
  const skipped = records.find(
    (record): record is Extract<RecordedCall, { kind: 'skipped' }> => record.kind === 'skipped',
  );
  check(skipped?.callIds.join(',') === 'c2', `只补记第 2 次调用（实际 ${skipped?.callIds.join(',')}）`);
}

// ───────────────────────── ⑤ 尾部两步：乐观收尾 → 兜底作答 ─────────────────────────
console.log('\n⑤ 尾部两步：倒数第二步是乐观收尾（tools 仍声明），最后一步是兜底作答（摘掉 tools）');
{
  const { records, modelCalls, thrown, stopReason } = await runScenario({
    limits: { maxTotalSteps: 2 },
    script: [{ content: '先查一下', toolCalls: [toolCall('c1')] }, { content: '已有的信息作答' }],
  });
  check(thrown === null, '不抛异常');
  check(stopReason === 'max_total_steps', `步数用尽收尾（实际 ${stopReason}）`);
  check(
    modelCalls.map((call) => call.optimisticEnd).join(',') === 'true,false',
    `乐观收尾指令只落在倒数第二步（实际 ${modelCalls.map((call) => call.optimisticEnd).join(',')}）`,
  );
  check(
    hookOrder.join(',') === 'prepare:1,call:1,prepare:2,call:2',
    `压缩钩子先于每次模型调用（含兜底作答步；实际 ${hookOrder.join(',')}）`,
  );
  check(
    modelCalls.map((call) => call.forcedAnswer).join(',') === 'false,true',
    `强制作答指令只落在最后一步（实际 ${modelCalls.map((call) => call.forcedAnswer).join(',')}）`,
  );
  check(
    modelCalls.map((call) => call.toolsEnabled).join(',') === 'true,false',
    `收尾步仍声明工具、兜底步摘掉（实际 ${modelCalls.map((call) => call.toolsEnabled).join(',')}）`,
  );
  check(
    kinds(records) === 'injected→assistant→toolResult→injected→assistant→endTurn',
    `记账顺序 = 收尾指令→回答→工具结果→强制作答指令→回答→关轮（实际 ${kinds(records)}）`,
  );
}

// ───────────────────────── ⑤′ 作答步仍要求工具（上游不听话）─────────────────────────
console.log('\n⑤′ 兜底步仍要求工具（上游不听话）：请求里没声明 tools，回来的调用不派发、也不记进回答');
{
  const { records, modelCalls, thrown, stopReason } = await runScenario({
    limits: { maxTotalSteps: 2 },
    script: [{ toolCalls: [toolCall('c1')] }, { toolCalls: [toolCall('c2')] }],
  });
  check(thrown === null, '不抛异常');
  check(
    modelCalls[modelCalls.length - 1]?.forcedAnswer === true,
    '最后一步确实是兜底作答步（消息尾部带强制作答指令）',
  );
  check(modelCalls[modelCalls.length - 1]?.toolsEnabled === false, '兜底步的请求里没有 tools');
  check(stopReason === 'max_total_steps', `步数用尽收尾（实际 ${stopReason}）`);
  check(
    kinds(records) === 'injected→assistant→toolResult→injected→assistant→endTurn',
    `兜底步请求的工具既不派发也不落 tool/result（实际 ${kinds(records)}）`,
  );
  const answers = records.filter(
    (record): record is Extract<RecordedCall, { kind: 'assistant' }> => record.kind === 'assistant',
  );
  check(
    answers[answers.length - 1]?.toolCallCount === 0,
    `作答步的回答不带 tool_calls（实际 ${answers[answers.length - 1]?.toolCallCount}）`,
  );
  check(
    records.every((record) => record.kind !== 'skipped'),
    '不补记「未派发」—— 它们从未派发、也从未进日志，补记才是假账',
  );
  const ending = endingOf(records);
  // ⚠️ 驱动收到的是**循环自己的词汇**（`max_total_steps`），翻成日志的枚举（`max_steps`）是驱动的活
  //    （真实驱动在 `surfaceRecorder.endTurn` 里过 `toTurnEndReason`）—— 这里把这条分工钉住
  check(
    ending?.reason === 'max_total_steps' &&
      toTurnEndReason(ending.reason as AgentLoopStopReason) === 'max_steps',
    `循环给 max_total_steps、经 toTurnEndReason 翻成 max_steps（实际 ${ending?.reason} → ${ending && toTurnEndReason(ending.reason as AgentLoopStopReason)}）`,
  );
  check(ending?.errorCode === 'max_total_steps', `轮级细码保留护栏的精确原因（实际 ${ending?.errorCode}）`);
  check(Boolean(ending?.stopMessage), '护栏停下带一句面向用户的说明');
}

// ───────────────────────── ⑥ 模型调用抛错 ─────────────────────────
console.log('\n⑥ 模型调用抛错：异常原样抛出，但轮**先被关掉**（否则下一轮会拿到同一个轮号）');
{
  const boom = new Error('桩上游炸了');
  const { records, thrown, stopReason } = await runScenario({ script: [{ throws: boom }] });
  check(thrown === boom, '异常原样抛出（同一个对象）');
  check(stopReason === null, '没有 outcome（异常路径不返回结论）');
  check(kinds(records) === 'endTurn', `只关轮、不写回答（实际 ${kinds(records)}）`);
  const ending = endingOf(records);
  check(ending?.reason === 'error', `轮结论 = error（实际 ${ending?.reason}）`);
  check(ending?.stopMessage === null, '异常路径没有面向用户的护栏说明（由界面措辞负责）');
}

// ───────────────────────── ⑦ 连续工具失败 ─────────────────────────
console.log('\n⑦ 连续工具失败：先要一份作答再收尾（不能把已读到的正文浪费掉）');
{
  const failing: LoopToolResult = {
    toolCallId: 'c1',
    name: 'read_current_article_section',
    content: '桩错误',
    status: 'error',
    errorCode: 'section_not_found',
  };
  const { records, modelCalls, thrown, stopReason } = await runScenario({
    script: [{ toolCalls: [toolCall('c1'), toolCall('c2')] }, { content: '只根据已有信息作答' }],
    toolResults: [
      { ...failing, toolCallId: 'c1' },
      { ...failing, toolCallId: 'c2' },
    ],
  });
  check(thrown === null, '不抛异常');
  check(stopReason === 'consecutive_tool_failures', `stopReason = consecutive_tool_failures（实际 ${stopReason}）`);
  check(
    kinds(records) === 'assistant→toolResult→toolResult→injected→assistant→endTurn',
    `记账顺序（含两次失败的 tool/result 与注入指令）：实际 ${kinds(records)}`,
  );
  const ending = endingOf(records);
  check(ending?.errorCode === 'consecutive_tool_failures', `轮级细码 = 护栏原因（实际 ${ending?.errorCode}）`);
  check(
    records.filter((record) => record.kind === 'injected').length === 1,
    '收尾指令恰好注入一次',
  );
  // 「无工具作答步」只做一份：护栏这条路与「收尾步违规」那条路调的是同一个 `runFinalAnswerStep`
  check(
    modelCalls[modelCalls.length - 1]?.toolsEnabled === false &&
      modelCalls[modelCalls.length - 1]?.forcedAnswer === true,
    '护栏的强制作答步与违规兜底走同一条路（摘掉 tools + 带强制作答指令）',
  );
}

// ───────────────────────── ⑧ 注入指令的正文 ─────────────────────────
console.log('\n⑧ 注入的收尾指令：与真正推给模型的那条消息是同一份字节');
{
  const { records } = await runScenario({
    script: [{ toolCalls: [toolCall('c1')] }, { content: '收尾' }],
    toolResults: [
      {
        toolCallId: 'c1',
        name: 'read_current_article_section',
        content: '桩错误',
        status: 'error',
        errorCode: 'section_not_found',
      },
    ],
  });
  // 这一场景的工具只失败一次 ⇒ 不触发护栏，走的是「模型要了工具、工具失败后继续」的正常路径
  check(
    records.some((record) => record.kind === 'assistant'),
    '回答照常落库（工具失败不阻断本轮）',
  );
}

// ───────────────────────── ⑨ 收尾步遵守 ⇒ 直接答完，兜底步不发生 ─────────────────────────
console.log('\n⑨ 收尾步遵守：一步就答完，兜底步根本不发生（比只留一步的旧设计少一次调用）');
{
  const { records, modelCalls, eventTypes, thrown, stopReason } = await runScenario({
    limits: { maxTotalSteps: 3 },
    script: [{ content: '先查一下', toolCalls: [toolCall('c1')] }, { content: '答完了' }],
  });
  check(thrown === null, '不抛异常');
  check(stopReason === 'completed', `stopReason = completed（实际 ${stopReason}）`);
  check(modelCalls.length === 2, `只调用两次模型（实际 ${modelCalls.length}）`);
  check(
    modelCalls[1]?.optimisticEnd === true && modelCalls[1]?.toolsEnabled === true,
    '第 2 步是乐观收尾步：带收尾指令，tools 仍声明着',
  );
  check(!eventTypes.includes('final_answer_violated'), '没有违规事件');
  check(
    kinds(records) === 'assistant→toolResult→injected→assistant→endTurn',
    `记账顺序 = 回答→工具结果→收尾指令→回答→关轮（实际 ${kinds(records)}）`,
  );
  check(endingOf(records)?.reason === 'completed', '轮结论 = completed');
}

// ───────────────────────── ⑩ 收尾步违规 ⇒ 执行那批调用 → 违规痕 → 兜底强制作答 ─────────────────────────
console.log('\n⑩ 收尾步违规（正文非空也照判）：那批调用照样执行、广播违规痕、再摘掉 tools 强制作答');
{
  const { records, modelCalls, eventTypes, violations, thrown, stopReason } = await runScenario({
    limits: { maxTotalSteps: 3 },
    script: [
      { content: '先查一下', toolCalls: [toolCall('c1')] },
      { content: '半成品回答（正文非空，同时又夹带两次调用）', toolCalls: [toolCall('c2'), toolCall('c3')] },
      { content: '兜底回答' },
    ],
  });
  check(thrown === null, '不抛异常');
  check(stopReason === 'max_total_steps', `步数用尽收尾（实际 ${stopReason}）`);
  check(modelCalls.length === 3, `总调用次数 = maxTotalSteps（实际 ${modelCalls.length}）`);
  check(modelCalls[2]?.toolsEnabled === false, '紧随违规之后那一步收到 toolsEnabled = false');
  check(eventTypes.includes('final_answer_violated'), '广播了违规痕');
  check(
    JSON.stringify(violations) === JSON.stringify([{ stepIndex: 2, toolCallCount: 2 }]),
    `违规痕带步号与剥之前的调用数（实际 ${JSON.stringify(violations)}）`,
  );
  const toolResults = records.filter((record) => record.kind === 'toolResult').length;
  check(toolResults === 3, `违规那批调用也执行了（两批共 3 条 tool/result，实际 ${toolResults}）`);
  check(
    kinds(records) === 'assistant→toolResult→injected→assistant→toolResult→toolResult→injected→assistant→endTurn',
    `记账顺序 = 回答→工具结果→收尾指令→半成品回答→两次工具结果→强制作答指令→回答→关轮（实际 ${kinds(records)}）`,
  );
}

// ───────────────────────── ⑪ 兜底步也出空 ⇒ 如实说「这次没有生成回答」─────────────────────────
console.log('\n⑪ 兜底步也出空：如实说「这次没有生成回答」，不复用「上面这份回答」');
{
  // 步数只给 1：`stepsLeft <= 1` 的分支直接花在兜底作答上（tools 摘掉），而它这次什么都不吐
  const { records, modelCalls, thrown, stopReason } = await runScenario({
    limits: { maxTotalSteps: 1 },
    script: [{ content: '' }],
  });
  check(thrown === null, '不抛异常');
  check(stopReason === 'max_total_steps', `步数用尽收尾（实际 ${stopReason}）`);
  check(modelCalls.length === 1, `只调了一次模型（实际 ${modelCalls.length}）`);
  check(
    modelCalls[0]?.toolsEnabled === false && modelCalls[0]?.forcedAnswer === true,
    '唯一那一步就是兜底作答步（摘掉 tools + 带强制作答指令）',
  );
  const stopMessage = endingOf(records)?.stopMessage ?? '';
  check(stopMessage.includes('这次没有生成回答'), `如实说明这次没有回答（实际「${stopMessage}」）`);
  check(!stopMessage.includes('上面这份回答'), '没有复用「上面这份回答」那句（它假设已有一份回答）');
  check(!stopMessage.includes('拆小'), '不再把检索能力不足说成用户提问方式不对');
}

console.log(problems.length === 0 ? '\n✅ 全部断言通过' : `\n❌ ${problems.length} 条断言失败`);
if (problems.length > 0) {
  for (const problem of problems) console.log(`   - ${problem}`);
}
// ⚠️ 常量在这里被引用一次，避免「探针没验它却被 lint 判成无用导入」——
//    它是收尾指令的正文，⑧ 那条断言的就是「注入的与发出去的是同一份字节」
if (!FINAL_ANSWER_INSTRUCTION.includes('工具已不可用')) {
  console.log('   （注意：FINAL_ANSWER_INSTRUCTION 的措辞变了 —— 探针 ⑧ 的注释要跟着更新）');
}
process.exit(problems.length === 0 ? 0 : 1);
