/**
 * 摘要的**执行器**：调一次模型 + 算钱 + 写四行（同一笔事务）
 *
 * 只做 IO 编排：切范围与拼 transcript 在 `events/summaryCompaction.ts`（纯函数），
 * 指令与请求在 `prompt/compactionSummary.ts`。失败/中断都留审计收口，绝不写半截摘要节点。
 */

import { prisma } from '@/lib/prisma';
import { estimateInputTypicalTokens } from '@/agent/turns/usage';
import { estimateTokensFromText } from '@/agent/context/tokenEstimate';
import { runChannelRequest } from '@/agent/driver/channelRequest';
import { billCompletedStep, settleStepInTransaction } from '@/agent/driver/stepBudget';
import {
  buildCompactionEndEvent,
  buildCompactionNodeEvent,
  buildCompactionStartEvent,
  buildCompactionSummaryEvent,
} from '@/agent/events/sessionEventBuilders';
import {
  planSummaryCompaction,
  buildSummaryTranscript,
  planSummaryOutputBudget,
} from '@/agent/events/summaryCompaction';
import { writeSessionEvents } from '@/agent/events/writer';
import { createClientGeneratedId } from '@/agent/events/steps';
import { modelOutputText } from '@/agent/loop/modelOutput';
import { buildCompactionSummaryRequest } from '@/agent/prompt/compactionSummary';
import { getUserQuota } from '@/agent/quota/quota';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import type { SessionEvent, SessionEventInput } from '@/agent/events/sessionEvents';
import { UpstreamRequestError } from '@/agent/upstream/upstreamRequestError';
import { UpstreamPartialError } from '@/agent/driver/channelRequest';
import { classifyFinishReason } from '@/agent/upstream/upstreamClassify';
import type { LoopModelCallResult } from '@/agent/loop/agentLoop';
import type { ModelRouteResult } from '@/agent/types';

export type SummaryCompactionOutcome =
  | { status: 'skipped'; reason: 'nothing_to_compact' | 'quota' }
  | { status: 'ok'; billedTokens: number; truncated: boolean; summarizedTurns: number }
  /** 失败/中断也带 `billedTokens`：上游花掉的那些照样结算，调用方要把这个数告诉用户 */
  | { status: 'failed'; errorCode: 'channel_error' | 'timeout' | 'empty_summary'; billedTokens: number }
  | { status: 'aborted'; billedTokens: number };

/**
 * 跑一次摘要：规划 → 额度闸 → 调模型 → 截断判定 → 计费 → 四行同事务
 * `skipped` 时一行不写、不置闸（下一步仍可裁剪）；只有 `ok` / `failed` 才让调用方置本轮闸
 */
export async function runSummaryCompaction(params: {
  userId: string;
  period: string;
  /** 游客日键：非空时摘要的实收也累加进全站游客日预算 */
  guestDayKey?: string | null;
  reservationId: string;
  channel: ModelRouteResult;
  sessionId: string;
  turn: number;
  triggerRatio: number;
  summaryMaxTokens: number;
  /** 当前文章标题（控制台会话为 null）：摘要要知道这段对话围绕哪一篇 */
  articleTitle: string | null;
  config: FreeBudgetConfig;
  events: readonly SessionEvent[];
  signal: AbortSignal;
}): Promise<SummaryCompactionOutcome> {
  const plan = planSummaryCompaction({
    events: params.events,
    currentTurn: params.turn,
    costModel: params.config.costModel,
  });
  // 当前轮之前没有可切内容：一行不写、不置闸 —— 下一次检查还能再来
  if (!plan) return { status: 'skipped', reason: 'nothing_to_compact' };

  // 摘要消息 id 同时是输入信封与将来回灌信封的种子（内容作者无从得知）
  const messageId = createClientGeneratedId();
  const transcript = buildSummaryTranscript(plan.nodes, {
    articleTitle: params.articleTitle,
    lastCompactionFailure: plan.lastFailure,
  });
  const request = buildCompactionSummaryRequest(transcript, messageId);
  const estimatedInputTokens = estimateInputTypicalTokens([request], params.config.costModel);

  // 额度闸只按「剩余 − 预估输入」收口，**不套会话预算**：摘要存在的理由就是上下文已超预算
  const quota = await getUserQuota(params.userId, params.period, params.config);
  const budget = planSummaryOutputBudget({
    remainingTokens: quota.remainingTokens,
    estimatedInputTokens,
    summaryMaxTokens: params.summaryMaxTokens,
  });
  if (!budget.ok) return { status: 'skipped', reason: 'quota' };

  /** 那次调用的用量明细：与 `billCompletedStep` 同一口径（权威给实收，否则给估算），行上的数与扣款一致 */
  const describeUsage = (result: LoopModelCallResult) =>
    result.hasAuthoritativeUsage
      ? {
          model: params.channel.model.apiModel,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          cacheReadTokens: result.cachedTokens,
          ...(result.reasoningTokens > 0 ? { reasoningTokens: result.reasoningTokens } : {}),
        }
      : {
          model: params.channel.model.apiModel,
          inputTokens: estimatedInputTokens,
          outputTokens: estimateTokensFromText(modelOutputText(result.contentBlocks), params.config.costModel),
          cacheReadTokens: 0,
          estimated: true as const,
        };

  const time = Date.now();
  const shadowedCount = plan.nodes.length;
  // 失败/中断的唯一出口：只写 start + end（**摘要不生效**），但**已经花掉的用量照常结算**
  // —— 上游的 prompt token 在中断之前就已经付了，不记账就等于让「反复 /compact 再取消」白刷站长的 Key
  const writeFailure = async (
    errorCode: string,
    aborted: boolean,
    outcome?: LoopModelCallResult,
  ): Promise<number> => {
    // 只在「上游确实产出过东西」时才计费：权威 usage 到了，或已经有内容块（正文 / 思考）
    const billable = Boolean(outcome && (outcome.hasAuthoritativeUsage || outcome.contentBlocks.length > 0));
    const billing = billable && outcome ? billCompletedStep(outcome, estimatedInputTokens) : null;
    const rows: SessionEventInput[] = [
      buildCompactionStartEvent({ turn: params.turn, triggerRatio: params.triggerRatio, time }),
      buildCompactionEndEvent({
        turn: params.turn,
        shadowedCount,
        errorCode,
        aborted,
        diagnostics: outcome
          ? {
              finishReason: outcome.finishReason,
              ...(billable ? { summaryUsage: describeUsage(outcome) } : {}),
            }
          : undefined,
        time,
      }),
    ];
    await prisma.$transaction(async (tx) => {
      await writeSessionEvents(tx, params.sessionId, rows);
      if (!billing) return;
      await settleStepInTransaction(tx, {
        userId: params.userId,
        period: params.period,
        guestDayKey: params.guestDayKey,
        reservationId: params.reservationId,
        modelId: params.channel.model.id,
        billing,
      });
    });
    return billing?.billedTokens ?? 0;
  };

  // 单条 user 消息 = 信封(transcript) + 指令；`toolsEnabled:false` 让模型没工具可调
  let result;
  try {
    result = await runChannelRequest({
      channel: params.channel,
      messages: [request],
      toolsEnabled: false,
      maxOutputTokens: budget.maxOutputTokens,
      signal: params.signal,
      onDelta: () => {},
    });
  } catch (error) {
    // 中断与失败分开：中断补 `end(aborted)`，其余按 `timeout` / `channel_error` 记
    if (params.signal.aborted) {
      // 中断也可能带着半截结果（`UpstreamPartialError.partial`）：有就照样结算已花的量
      const billedTokens = await writeFailure(
        'aborted',
        true,
        error instanceof UpstreamPartialError ? error.partial : undefined,
      );
      return { status: 'aborted', billedTokens };
    }
    const errorCode =
      error instanceof UpstreamRequestError && error.errorClass === 'timeout' ? 'timeout' : 'channel_error';
    console.warn('[Ask Compaction] 摘要调用失败，本轮降级为只裁剪', {
      sessionId: params.sessionId,
      turn: params.turn,
      errorCode,
      error,
    });
    // 上游已吐了半截时带着判别证据落库（超时 / 传输错误也走这条）
    const billedTokens = await writeFailure(
      errorCode,
      false,
      error instanceof UpstreamPartialError ? error.partial : undefined,
    );
    return { status: 'failed', errorCode, billedTokens };
  }

  // 用户中断：`runChannelRequest` 中断时**返回**快照（不抛），所以必须先看这个标志 ——
  // 否则半截纪要会被当成成功落库并记账，或空正文被误记成 `empty_summary`（原因说错了）
  if (result.aborted || params.signal.aborted) {
    const billedTokens = await writeFailure('aborted', true, result);
    return { status: 'aborted', billedTokens };
  }

  // 空输出按失败收口：没有正文就没有可落库的纪要，宁可只裁剪
  const text = modelOutputText(result.contentBlocks).trim();
  if (!text) {
    console.warn('[Ask Compaction] 摘要输出为空，本轮降级为只裁剪', {
      sessionId: params.sessionId,
      turn: params.turn,
      requestMaxOutputTokens: budget.maxOutputTokens,
      finishReason: result.finishReason,
      outputTokens: result.outputTokens,
      reasoningTokens: result.reasoningTokens,
    });
    // 空正文仍可能烧了整份预算（推理模型把 max_tokens 全用在思考上）：用量照记、照结算
    const billedTokens = await writeFailure('empty_summary', false, result);
    return { status: 'failed', errorCode: 'empty_summary', billedTokens };
  }

  // 两路判定：上游 finish_reason 说是截断，或没给时看输出是否顶到本次上限；采用残件但留痕，**不重试**
  const truncated =
    classifyFinishReason(result.finishReason).errorCode === 'length_truncated' ||
    result.outputTokens >= budget.maxOutputTokens;
  if (truncated) {
    console.warn('[Ask Compaction] 摘要被截断（不重试；末尾三节的信息已丢失）', {
      sessionId: params.sessionId,
      turn: params.turn,
      outputTokens: result.outputTokens,
      summaryMaxTokens: budget.maxOutputTokens,
    });
  }

  // 兜底输入口径：上游没给 usage 时按「信封 + 指令」的典型值估算（与额度闸同一个数）
  const billing = billCompletedStep(result, estimatedInputTokens);
  // 与结算同源：明细走同一个 `describeUsage`，行上的数与扣款一致
  const summaryUsage = describeUsage(result);

  // 四行顺序固定：start → summary → 节点 → end，`end` 是本事务最后一条
  const rows: SessionEventInput[] = [
    buildCompactionStartEvent({ turn: params.turn, triggerRatio: params.triggerRatio, time }),
    buildCompactionSummaryEvent({
      turn: params.turn,
      startSeq: plan.startSeq,
      endSeq: plan.endSeq,
      shadowedSeqs: plan.sourceEventSeqs,
      summarizedTurns: plan.summarizedTurns,
      summarizedMessages: plan.summarizedMessages,
      shadowedTokenCount: plan.shadowedTokenCount,
      summaryUsage,
      errorCode: null,
      truncated,
      time,
    }),
    buildCompactionNodeEvent({
      turn: params.turn,
      text,
      startSeq: plan.startSeq,
      endSeq: plan.endSeq,
      sourceEventSeqs: plan.sourceEventSeqs,
      messageId,
      time,
    }),
    buildCompactionEndEvent({ turn: params.turn, shadowedCount, errorCode: null, time }),
  ];

  // 事件行与结算同一笔事务：要么都落、要么都不落；`modelId` 用实际通道（池子用量按它记）
  await prisma.$transaction(async (tx) => {
    await writeSessionEvents(tx, params.sessionId, rows);
    await settleStepInTransaction(tx, {
      userId: params.userId,
      period: params.period,
      guestDayKey: params.guestDayKey,
      reservationId: params.reservationId,
      modelId: params.channel.model.id,
      billing,
    });
  });

  return { status: 'ok', billedTokens: billing.billedTokens, truncated, summarizedTurns: plan.summarizedTurns };
}
