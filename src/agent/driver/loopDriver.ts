import { prisma } from '@/lib/prisma';
import { addModelCall, createTurnUsage, estimateInputTypicalTokens } from '@/agent/turns/usage';
import { executeToolCall } from '@/agent/tool';
import { runChannelCall } from '@/agent/driver/channelFailover';
import type { ChannelRetryNotice } from '@/agent/upstream/modelRetry';
import { injectedUserMessageRow, skippedToolCallRows, toolResultRow } from '@/agent/driver/eventRows';
import {
  buildAssistantCallFailedEvent,
  buildAssistantMessageEvent,
  buildNoticeEvent,
  buildToolCallEvent,
} from '@/agent/events/sessionEventBuilders';
import { turnFinishCode } from '@/agent/driver/outcomeCodes';
import { resolveStepOutputBudget } from '@/agent/driver/stepBudget';
import { runSummaryCompaction } from '@/agent/driver/summaryCompaction';
import { runToolPrune } from '@/agent/driver/toolPrune';
import { createStepBatch } from '@/agent/driver/stepBatch';
import { closeTurnTail } from '@/agent/driver/turnTail';
import { TurnAbortedError, TurnBudgetStopError } from '@/agent/driver/turnStops';
import type { AgentLoopDriver, AgentLoopEvent, LoopModelCallResult, LoopToolResult } from '@/agent/loop/agentLoop';
import { DEFAULT_AGENT_STRUCTURAL_LIMITS, type AgentLoopStopReason } from '@/agent/loop/loopGuards';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import type { TurnReservation } from '@/agent/quota/quota';
import { loadSessionEvents } from '@/agent/session/readModels';
import { projectMessages, toLoopMessages } from '@/agent/events/sessionProjection';
import type { SessionEvent, SessionEventInput } from '@/agent/events/sessionEvents';
import type { ModelRouteResult, TurnIo } from '@/agent/types';
import type { UpstreamErrorInfo } from '@/agent/upstream/upstreamClassify';
import { writeSessionEvents } from '@/agent/events/writer';
import { createClientGeneratedId } from '@/agent/events/steps';
import type { WallClockBudgets } from '@/agent/upstream/requestWallClock';

export interface LoopDriverParams {
  sessionId: string;
  userId: string;
  turn: number;
  period: string;
  /** 游客本轮日键：每步结算时累加进全站游客日预算；登录用户为 null */
  guestDayKey?: string | null;
  sessionTurnToken: string;
  reservation: TurnReservation;
  /** 开轮时定下的通道（钉住的优先）：failover 的起点 */
  channel: ModelRouteResult;
  /** 会话行上钉住的通道 id（null = 没钉过）：实际服务的那条不同就静默改写（§11.5） */
  pinnedModelId: string | null;
  /** 本轮选区（`read_article_section` 省略 heading 时当缺省） */
  selection: { heading: string | null; quote: string | null };
  /** 本轮是哪一篇文章（控制台会话为 null） */
  article: { articleId: string | null };
  /** 当前文章标题（会话级常量；控制台会话为 null）：摘要 transcript 用 */
  articleTitle: string | null;
  config: FreeBudgetConfig;
  /** 不可信信封的种子：重建上下文时按同一颗现封（与装配同源，字节才对得上） */
  envelopeSeed: string;
  fallbackInputTokens: number;
  requestSignal: AbortSignal;
  wallClock?: Partial<WallClockBudgets>;
  io: TurnIo;
}

export interface LoopDriver extends AgentLoopDriver {
  /** 循环广播的每个事件都进这里（步边界 → 事件行 + 帧） */
  handleEvent(event: AgentLoopEvent): void;
  /**
   * `/compact` 的回复行：**不占步**（`step: 0`）、来源 `plugin:'ask-compact'`（不是模型产出）
   * 写完记住 messageId —— 收尾的 `done` 帧要把它交给客户端替换占位
   */
  recordCompactReply(text: string): Promise<void>;
  /**
   * 一条界面提示行（`app/notice`）：**不是模型说的话**、不进装配（无 `surfaceOp`）
   *
   * 今天只有一个调用方：`/compact` 被用户中断时告知「这次调用已计入额度」。
   */
  recordNotice(text: string): Promise<void>;
}

/**
 * 重试 / 换通道的一句话（`status` 帧）—— 只解释**沉默**，不说原因码（原因仍只在事件日志里）
 */
function describeRetryStatus(notice: ChannelRetryNotice): string {
  return notice.reason === 'switch_channel'
    ? '上游暂时没响应，正在切换备用通道…'
    : `上游暂时没响应，正在重试（第 ${notice.attempt} 次尝试）…`;
}

/**
 * **循环驱动**：`AgentLoopDriver` 八方法的装配处（内核零 IO，IO 边界只在这一层）
 *
 * 它只把八方法接到各自的零件上（`channelFailover` / `stepBatch` / `stepBudget` / `eventRows`）、维护本轮
 * 的会话级状态（用量 / 钉住 / 失败）、把循环的结局翻成轮末收口 —— 每步一整批与细码判据都不在这里重写一遍。
 */
export function createLoopDriver(params: LoopDriverParams): LoopDriver {
  const startedAt = Date.now();
  const usage = createTurnUsage();
  /** 兜底记账的输入 token：压缩重建消息后要跟着重算（`stepBatch` 在提交时现取） */
  let fallbackInputTokens = params.fallbackInputTokens;
  /** 本轮的内存指纹表：同一条调用重复了几次（语义去重，零 schema，见 §11.5） */
  const fingerprints = new Map<string, number>();

  const batch = createStepBatch({
    sessionId: params.sessionId,
    userId: params.userId,
    turn: params.turn,
    period: params.period,
    guestDayKey: params.guestDayKey,
    reservationId: params.reservation.reservationId,
    fallbackInputTokens: () => fallbackInputTokens,
    requestSignal: params.requestSignal,
    io: params.io,
    currentModelId: () => servedChannel?.model.id ?? null,
  });

  let lastAssistantMessageId: string | null = null;
  let servedChannel: ModelRouteResult | null = null;
  let currentPinId = params.pinnedModelId;
  let firstDeltaAt: number | null = null;
  let turnFailure: UpstreamErrorInfo | null = null;
  /** 最后一步的「回答被砍」细码（截断 / 内容过滤 / 上游中断）：轮的结论码候补，见 `turnFinishCode` */
  let lastAnswerCode: string | null = null;
  let budgetStop: TurnBudgetStopError | null = null;
  /** 本轮是否已摘过一次（成功或失败都置闸）；摘要不开步，`/compact` 走另一条入口不受此限 */
  let summarizedThisTurn = false;
  /** 本轮是否到过任何用户可见内容（正文**或**思考）：决定失败时发 `error` 还是 `done` 帧 */
  let hasVisibleContent = false;
  /** 当前模型步的帧身份（`step/start` 行 id）：步快照的 `running` 与终态帧共用它 */
  let openModelStep: { id: string; stepIndex: number } | null = null;
  /** 工具步的帧身份（`toolCall.id` → 行 id / 开始时刻 / 步内序号）：settled 帧补全同一份快照 */
  const toolStepFrames = new Map<string, { id: string; startedAt: number; orderInStep: number }>();
  /** 每步已派发的工具数（帧的 `orderInStep` 只服务渲染排序，与投影按行序算出的值同序） */
  const nextToolOrder = new Map<number, number>();

  /** 实际服务的那条与钉住的那条不一致 ⇒ 静默改写会话行（否则会话会卡在一条已下架的模型上，§11.5） */
  async function pinServedChannel(): Promise<void> {
    const served = servedChannel;
    if (!served || served.model.id === currentPinId) return;
    currentPinId = served.model.id;
    try {
      await prisma.askSession.update({
        where: { id: params.sessionId },
        data: { pinnedModelId: served.model.id },
      });
      console.warn('[Ask Model Pinned]', { sessionId: params.sessionId, modelId: served.model.id });
    } catch (error) {
      console.warn('[Ask Model Pin Failed]', { sessionId: params.sessionId, error });
    }
  }

  return {
    /** 循环广播的每个事件都进这里：开步 / 收步结果 / 落工具行 / 步末提交；收尾步违规与 stopped 只留痕 */
    handleEvent(event: AgentLoopEvent): void {
      switch (event.type) {
        case 'model_call_started': {
          const { id } = batch.open(event.stepIndex, event.startedAt);
          openModelStep = { id, stepIndex: event.stepIndex };
          params.io.sendFrame({
            type: 'step',
            step: {
              id,
              stepIndex: event.stepIndex,
              orderInStep: 0,
              kind: 'model',
              status: 'running',
              model: servedChannel?.model.apiModel ?? params.channel.model.apiModel,
              startedAt: new Date(event.startedAt).toISOString(),
            },
          });
          break;
        }
        case 'model_call_settled':
          batch.noteResult(event.result);
          break;
        case 'model_call_failed':
          batch.noteFailure(event.error);
          break;
        case 'tool_started': {
          const row = buildToolCallEvent({
            context: { turn: params.turn, step: event.stepIndex, time: event.startedAt },
            call: event.toolCall,
          });
          batch.push(row);
          // 工具步在帧里的身份：同一个 id 贯穿 running → settled，客户端按 id 合并同一块
          const orderInStep = nextToolOrder.get(event.stepIndex) ?? 1;
          nextToolOrder.set(event.stepIndex, orderInStep + 1);
          toolStepFrames.set(event.toolCall.id, { id: row.id, startedAt: event.startedAt, orderInStep });
          params.io.sendFrame({
            type: 'tool',
            step: {
              id: row.id,
              stepIndex: event.stepIndex,
              orderInStep,
              parentStepId: openModelStep?.id ?? null,
              kind: 'tool',
              status: 'running',
              toolName: event.toolCall.name,
              toolArguments: event.toolCall.rawArguments,
              startedAt: new Date(event.startedAt).toISOString(),
            },
          });
          break;
        }
        case 'tool_settled': {
          // 工具结果那一行由 `recordToolResult` 落（落库与回填同一条载荷），这里只补帧的终态
          const frame = toolStepFrames.get(event.toolCall.id);
          if (!frame) break;
          params.io.sendFrame({
            type: 'tool',
            step: {
              id: frame.id,
              stepIndex: event.stepIndex,
              orderInStep: frame.orderInStep,
              parentStepId: openModelStep?.id ?? null,
              kind: 'tool',
              status: event.result.status,
              toolName: event.toolCall.name,
              toolArguments: event.toolCall.rawArguments,
              toolResult: event.result.content,
              errorCode: event.result.errorCode ?? null,
              latencyMs: event.result.latencyMs,
              startedAt: new Date(frame.startedAt).toISOString(),
              finishedAt: new Date(event.finishedAt).toISOString(),
            },
          });
          break;
        }
        case 'step_finished': {
          const end = batch.closeAtStepEnd();
          const step = openModelStep;
          openModelStep = null;
          if (!end || !step) break;
          // 该步那次调用的用量（`step/end` 不存 token，只有 `assistant/message` 与这里的内存累加器有）
          const callUsage = usage.calls.find((entry) => entry.stepIndex === event.stepIndex);
          params.io.sendFrame({
            type: 'step',
            step: {
              id: step.id,
              stepIndex: event.stepIndex,
              orderInStep: 0,
              kind: 'model',
              status: end.status,
              model: servedChannel?.model.apiModel ?? params.channel.model.apiModel,
              errorCode: end.errorCode,
              inputTokens: callUsage?.inputTokens ?? null,
              outputTokens: callUsage?.outputTokens ?? null,
              reasoningTokens: callUsage?.reasoningTokens ?? null,
              latencyMs: end.latencyMs,
              startedAt: end.startedAt,
              finishedAt: end.finishedAt,
            },
          });
          break;
        }
        case 'final_answer_violated':
          // log-only（§10.5）：它是「乐观收尾还值不值得」的唯一来源，绝不写成 surface 事件
          console.warn('[Ask Loop] 收尾步仍然请求了工具', {
            sessionId: params.sessionId,
            stepIndex: event.stepIndex,
            toolCallCount: event.toolCallCount,
          });
          break;
        case 'stopped':
          break;
      }
    },

    /**
     * 每步之前：到水位就裁剪工具结果；用**裁剪后**的消息重算，仍到水位才摘要
     *
     * 只有「确实写进了库」才重建消息 —— 否则内存与库分叉；任何失败都只降级，不挡这一步。
     */
    async prepareStep({ messages, signal }): Promise<void> {
      if (signal.aborted) return;
      const { compaction, contextTokensPerSession, costModel } = params.config;
      if (!compaction.autoEnabled) return;

      /** 用库里的最新投影原地重建 `messages`（装配同一条口径，字节与库一致） */
      const rebuildFromLog = (events: readonly SessionEvent[]): void => {
        const projected = projectMessages(events);
        if (projected.degraded) {
          console.warn('[Ask Compaction] 重建上下文时工具链不平衡，按投影结果继续', {
            sessionId: params.sessionId,
            degraded: projected.degraded,
          });
        }
        // ⚠️ `toLoopMessages` 会跳过 system（装配时它是单独拼的一条）——重建必须把它原样留在队首，
        // 否则裁剪/摘要之后这一轮就**没有系统提示词**了
        const system = messages[0]?.role === 'system' ? messages[0] : null;
        const history = toLoopMessages(projected.messages, params.envelopeSeed);
        messages.splice(0, messages.length, ...(system ? [system, ...history] : history));
        fallbackInputTokens = estimateInputTypicalTokens(messages, costModel);
      };

      try {
        const threshold = contextTokensPerSession * compaction.triggerRatio;
        if (estimateInputTypicalTokens(messages, costModel) < threshold) return;

        // 先把上一步的行落库：重建与摘要都要读到完整历史
        await batch.flushPending();

        const pruned = await runToolPrune({
          sessionId: params.sessionId,
          headChars: compaction.toolResultHeadChars,
          tailBudgetChars: compaction.toolResultTailChars,
          costModel,
        });
        let events: SessionEvent[] | null = null;
        if (pruned.pruned > 0) {
          events = await loadSessionEvents(params.sessionId);
          rebuildFromLog(events);
        }

        if (!compaction.summaryEnabled || summarizedThisTurn) return;
        if (estimateInputTypicalTokens(messages, costModel) < threshold) return;

        const summary = await runSummaryCompaction({
          userId: params.userId,
          period: params.period,
          guestDayKey: params.guestDayKey,
          reservationId: params.reservation.reservationId,
          channel: params.channel,
          sessionId: params.sessionId,
          turn: params.turn,
          triggerRatio: compaction.triggerRatio,
          summaryMaxTokens: compaction.summaryMaxTokens,
          articleTitle: params.articleTitle,
          config: params.config,
          events: events ?? (await loadSessionEvents(params.sessionId)),
          signal,
        });
        if (summary.status === 'ok' || summary.status === 'failed') summarizedThisTurn = true;
        if (summary.status === 'ok') rebuildFromLog(await loadSessionEvents(params.sessionId));
      } catch (error) {
        console.warn('[Ask Compaction] 压缩失败，本步按原上下文继续', { sessionId: params.sessionId, error });
      }
    },

    /** 一步 = 一次上游调用：先等上一步落库 → 每步闸 → 通道 failover → 记账 + 钉住（重试留痕在 failover 里） */
    async callModel({ messages, signal, turn, step: stepIndex, toolsEnabled }): Promise<LoopModelCallResult> {
      await batch.flushPending();

      const budget = await resolveStepOutputBudget({
        userId: params.userId,
        period: params.period,
        config: params.config,
        reservationId: params.reservation.reservationId,
        messages,
      });
      if (!budget.ok) {
        budgetStop = budget.stop;
        throw budget.stop;
      }

      // 已经流给用户的正文：中断时按它兜底结算（上游对这段照样计费）
      let emittedText = '';
      const outcome = await runChannelCall({
        turn,
        step: stepIndex,
        startChannel: params.channel,
        messages,
        toolsEnabled,
        maxOutputTokens: budget.maxOutputTokens,
        signal,
        wallClock: params.wallClock,
        // 还剩多少墙钟可供重试：不够一次退避就不再试（不然只是把用户拖到墙钟那把硬闸上）
        remainingWallClockMs: () =>
          DEFAULT_AGENT_STRUCTURAL_LIMITS.maxWallClockMs - (Date.now() - startedAt),
        onRow: (row) => batch.push(row),
        onRetryNotice: (notice) =>
          params.io.sendFrame({ type: 'status', text: describeRetryStatus(notice) }),
        onDelta: (text, channelKind) => {
          // 思考与正文都实时下发：帧带 channel，客户端分别进思考块与正文（思考绝不混进正文）
          if (firstDeltaAt === null) firstDeltaAt = Date.now();
          hasVisibleContent = true;
          if (channelKind === 'text') emittedText += text;
          params.io.sendFrame({ type: 'delta', text, channel: channelKind, stepIndex });
        },
      });

      if (outcome.kind === 'aborted') {
        batch.push(
          buildAssistantCallFailedEvent({
            turn,
            step: stepIndex,
            reason: 'user_cancelled',
            time: Date.now(),
          }),
        );
        // 中断不是免费：已流出的正文按兜底估算结算，否则「点停止」会把已花的 token 从账上抹掉
        if (emittedText) {
          batch.noteResult({
            contentBlocks: [{ type: 'text', text: emittedText }],
            finishReason: 'aborted',
            toolCalls: [],
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            reasoningTokens: 0,
            hasAuthoritativeUsage: false,
            latencyMs: Date.now() - startedAt,
            aborted: true,
          });
        }
        throw new TurnAbortedError('用户中断');
      }

      if (outcome.kind === 'failed') {
        batch.push(
          buildAssistantCallFailedEvent({
            turn,
            step: stepIndex,
            reason: outcome.failure.errorClass,
            time: Date.now(),
          }),
        );
        turnFailure = outcome.failure;
        throw outcome.error;
      }

      if (outcome.kind === 'partial') {
        batch.push(
          buildAssistantCallFailedEvent({
            turn,
            step: stepIndex,
            reason: outcome.failure.errorClass,
            time: Date.now(),
          }),
        );
        // 已经吐过正文：那段内容是用户付过钱的东西 —— **照常归档**（不重试，也不把它丢掉）
        turnFailure = outcome.failure;
        batch.notePartialFailure(outcome.failure.errorClass);
        await pinServedChannel();
        return { ...outcome.result, toolCalls: [], aborted: false };
      }

      servedChannel = outcome.channel;
      lastAnswerCode = turnFinishCode(outcome.result);
      addModelCall(usage, {
        stepIndex,
        model: outcome.channel.model.apiModel,
        inputTokens: outcome.result.inputTokens,
        outputTokens: outcome.result.outputTokens,
        cachedTokens: outcome.result.cachedTokens,
        reasoningTokens: outcome.result.reasoningTokens,
        authoritative: outcome.result.hasAuthoritativeUsage,
        latencyMs: outcome.result.latencyMs,
      });
      await pinServedChannel();
      return outcome.result;
    },

    /** 一次工具调用：闸序（名字 / 指纹 / 幂等键 / 当日额度）在 `tool/registry.ts`，这里只注入身份、文章、选区与计时 */
    async executeTool({ toolCall }): Promise<LoopToolResult> {
      const startedAtMs = Date.now();
      const result = await executeToolCall(
        { toolCall, userId: params.userId, fingerprints },
        { reader: prisma, rag: prisma, article: params.article, selection: params.selection },
        prisma,
      );
      return { ...result, latencyMs: Date.now() - startedAtMs };
    },

    /** 该步产出落成 `assistant/message`（内容块与用量取自步结果），并记住最后一条消息 id —— `done` 帧要交回客户端 */
    recordAssistantMessage({ step: stepIndex, message }): void {
      const result = batch.currentResult();
      if (!result) throw new Error('助手消息落在没有产出的步里');
      const channel = servedChannel ?? params.channel;

      const event = buildAssistantMessageEvent({
        context: { turn: params.turn, step: stepIndex, time: Date.now() },
        message,
        contentBlocks: result.contentBlocks,
        provider: channel.model.provider,
        model: channel.model.apiModel,
        usage: {
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          totalTokens: result.inputTokens + result.outputTokens,
          cacheReadTokens: result.cachedTokens,
          ...(result.reasoningTokens > 0 ? { reasoningTokens: result.reasoningTokens } : {}),
          ...(result.hasAuthoritativeUsage ? {} : { estimated: true as const }),
        },
        interrupted: result.aborted,
        // 这条消息只记「**这段回答被中途切断**」（超时 / 上游断流那半次）：轮的结论码在 `turn/end`
        errorCode: batch.currentPartialFailureCode(),
      });

      lastAssistantMessageId = event.data.message.id;
      batch.push(event);
    },

    /** 循环注入的收尾指令落成 `user/message`（`plugin` 按 `marker` 分；界面不渲染成用户提问） */
    recordInjectedUserMessage({ step: stepIndex, message }): void {
      batch.push(
        injectedUserMessageRow({
          context: { turn: params.turn, step: stepIndex, time: Date.now() },
          message,
        }),
      );
    },

    /** 工具结果落成 `tool/result`：**载荷原文 + 脚注**两栏（信封只在线上那一刻现封，绝不落库） */
    recordToolResult({ step: stepIndex, message, isError, errorCode, footnote }): void {
      batch.push(
        toolResultRow({
          context: { turn: params.turn, step: stepIndex, time: Date.now() },
          message,
          isError,
          errorCode,
          footnote,
        }),
      );
    },

    /** 中断时把**没派发**的调用成对补记（`tool/call` + `tool/result`）：缺配对会让整轮被配对校验丢掉 */
    recordSkippedToolCalls({ step: stepIndex, toolCalls }): void {
      const context = { turn: params.turn, step: stepIndex, time: Date.now() };
      for (const row of skippedToolCallRows({ context, toolCalls })) batch.push(row);
    },

    /** 轮末：等最后一批落地 → 按事实定停因与轮级细码（中断 / 预算 / 上游 / 回答被砍 / 内核给的那档）→ 交给 `turnTail` */
    async endTurn({ reason, errorCode, stopMessage }): Promise<void> {
      await batch.flushPending();

      // 用户中断在生命周期里走的是 `error` 那档（异常路径），但事实是「用户停了」—— 按事实记
      const aborted = params.requestSignal.aborted;
      const finalCode = budgetStop ? budgetStop.errorCode : (turnFailure?.errorClass ?? errorCode ?? lastAnswerCode);
      // 回答被砍（截断 / 内容过滤）要落到 `error` 那档，与单跳时代同形（正常答完的 'completed' 除外：
      // 那时还留着它，客户端靠 errorCode 提示「回答被截断」）
      const finalReason: AgentLoopStopReason | 'error' = aborted
        ? 'aborted'
        : budgetStop
          ? 'error'
          : reason === 'completed' && lastAnswerCode
            ? 'error'
            : reason;

      await closeTurnTail({
        sessionId: params.sessionId,
        userId: params.userId,
        turn: params.turn,
        sessionTurnToken: params.sessionTurnToken,
        reservation: params.reservation,
        reason: finalReason,
        errorCode: finalCode,
        stopMessage: stopMessage ?? budgetStop?.stopMessage ?? null,
        hasAnswer: hasVisibleContent,
        usage,
        // 首 token 延迟（对齐单跳时代的语义）：一次都没到过 token 时用端到端耗时
        latencyMs: firstDeltaAt ? firstDeltaAt - startedAt : Date.now() - startedAt,
        channel: servedChannel ? { id: servedChannel.model.id, apiModel: servedChannel.model.apiModel } : null,
        failure: turnFailure,
        lastAssistantMessageId,
        io: params.io,
      });
    },

    async recordCompactReply(text: string): Promise<void> {
      const messageId = createClientGeneratedId();
      const row: SessionEventInput = {
        id: createClientGeneratedId(),
        type: 'assistant/message',
        time: Date.now(),
        data: {
          turn: params.turn,
          step: 0,
          message: {
            id: messageId,
            role: 'assistant',
            content: [{ type: 'text', text }],
            source: { kind: 'plugin', plugin: 'ask-compact' },
          },
        },
        surfaceOp: { op: 'append' },
      };
      // 不走步批：手动压缩没有步，这条回复与 turn/end 各写各的（收尾批随后写）
      await writeSessionEvents(prisma, params.sessionId, [row]);
      lastAssistantMessageId = messageId;
      hasVisibleContent = true;
    },

    async recordNotice(text: string): Promise<void> {
      // 会话级行（没有 turn/step）：走的是既有 `app/notice` 形状，不新造类型
      await writeSessionEvents(prisma, params.sessionId, [buildNoticeEvent({ text, time: Date.now() })]);
    },

    /** 注入时钟：内核用它判墙钟护栏与每步耗时（本实现就是 `Date.now()`） */
    now(): number {
      return Date.now();
    },
  };
}
