/**
 * 摘要的**纯计算**（不读时钟、不碰 prisma、不发请求）：切范围、拼 transcript、算输出预算
 *
 * 范围固定为「当前轮之前的全部 active 行」—— 不保留尾部轮次。当前轮与 `system/message` 永不入。
 */

import { estimateTokensFromText, type CostModel } from '@/agent/context/tokenEstimate';
import type { EventMessage } from '@/agent/events/sessionEvents';
import { foldSurfaceNodes, type SurfaceNode } from '@/agent/events/sessionProjection';
import { COMPACTION_SUMMARY_PLUGIN } from '@/agent/prompt/compactionSummaryEnvelope';
import { MIN_USABLE_OUTPUT_TOKENS } from '@/agent/quota/budget';

/** 一次摘要的范围与规模（`nodes` 是范围内按 active 顺序的节点，拼 transcript 用） */
export interface SummaryPlan {
  /** 范围内 active 最早节点的 seq（插入锚点） */
  startSeq: number;
  /** 范围内最后一个节点的 seq（主块末尾，仅元数据） */
  endSeq: number;
  /** 真正被替换的 seq 集合 */
  sourceEventSeqs: number[];
  summarizedTurns: number;
  summarizedMessages: number;
  shadowedTokenCount: number;
  nodes: SurfaceNode[];
  /** 最近一次失败的压缩（只说哪一轮 + 什么码）：下一次摘要要知道上次为什么没压成 */
  lastFailure: { turn: number; errorCode: string } | null;
}

/** 一条节点对模型可见的文本（正文 + 工具调用名与参数 + 工具结果载荷；不含 reasoning） */
function nodeText(message: EventMessage): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === 'text') parts.push(block.text);
    else if (block.type === 'tool-call') parts.push(`${block.name} ${block.arguments}`);
    else if (block.type === 'tool-result') parts.push(block.content.map((part) => part.text).join(''));
  }
  return parts.join('\n');
}

/** transcript 里的角色标记（我们自己的字面量） */
function roleLabel(message: EventMessage): string {
  if (message.source.kind === 'tool') return '工具结果';
  if (message.role === 'assistant') return '助手';
  if (message.source.kind === 'plugin') return '系统注入';
  return '用户';
}

/**
 * 规划一次摘要：范围 = **当前轮之前**的全部 active 行；没有可切内容时返回 `null`
 *
 * 上一条检查点（`plugin:'compaction'`）在范围内、会被一起吞掉 —— 这让切点单调只增。
 */
export function planSummaryCompaction(params: {
  events: Parameters<typeof foldSurfaceNodes>[0];
  currentTurn: number;
  costModel: CostModel;
}): SummaryPlan | null {
  const candidates = foldSurfaceNodes(params.events).filter(
    (node) => node.event.type !== 'system/message' && node.event.turn !== null && node.event.turn < params.currentTurn,
  );
  if (candidates.length === 0) return null;

  // 轮数按 `turn/start` 数：上一条检查点吞掉的老轮在 active 里已无行，但它们的轮号仍在日志里
  const summarizedTurns = new Set(
    params.events
      .filter((event) => event.type === 'turn/start' && event.turn !== null && event.turn < params.currentTurn)
      .map((event) => event.turn as number),
  ).size;

  let shadowedTokenCount = 0;
  for (const node of candidates) {
    shadowedTokenCount += estimateTokensFromText(nodeText(node.message), params.costModel);
  }

  const startSeq = candidates[0].event.seq;
  const endSeq = candidates[candidates.length - 1].event.seq;
  // 审计行不是 surface 节点，进不了 transcript —— 这里捞出「最近一次失败」，再由拼装补一段说明
  const failures = params.events.filter(
    (event) =>
      event.type === 'compaction/end' &&
      event.turn !== null &&
      event.turn < params.currentTurn &&
      typeof (event.data as { errorCode?: unknown }).errorCode === 'string',
  );
  const lastFailed = failures.at(-1);
  const lastFailure = lastFailed
    ? { turn: lastFailed.turn as number, errorCode: (lastFailed.data as { errorCode: string }).errorCode }
    : null;

  return {
    startSeq,
    endSeq,
    sourceEventSeqs: candidates.map((node) => node.event.seq),
    summarizedTurns,
    summarizedMessages: candidates.length,
    shadowedTokenCount,
    nodes: candidates,
    lastFailure,
  };
}

/** transcript 的两段补充：`system/message` 与审计行都在范围外，只能由调用方补进来 */
export interface SummaryTranscriptExtras {
  /** 当前文章标题：不加它，摘要分不清「同一篇的小节」与「换了文章」 */
  articleTitle?: string | null;
  /** 最近一次失败的压缩：只给轮号与错误码，别让模型去猜失败原因 */
  lastCompactionFailure?: { turn: number; errorCode: string } | null;
}

/**
 * 拼 transcript：文章标题打头，正文每条前加角色标记，失败记录收尾
 *
 * 上一条检查点用 `<compacted-summary>` 包住（指令最后一条靠它识别）；`system/message` 与 reasoning 永不出现。
 */
export function buildSummaryTranscript(
  nodes: readonly SurfaceNode[],
  extras: SummaryTranscriptExtras = {},
): string {
  const lines = nodes
    .map((node) => {
      const text = nodeText(node.message);
      const isPreviousCheckpoint =
        node.message.source.kind === 'plugin' && node.message.source.plugin === COMPACTION_SUMMARY_PLUGIN;
      return isPreviousCheckpoint
        ? `<compacted-summary>\n${text}\n</compacted-summary>`
        : `【${roleLabel(node.message)}】${text}`;
    });
  if (extras.articleTitle) lines.unshift(`【当前文章】${extras.articleTitle}`);
  const failure = extras.lastCompactionFailure;
  if (failure) {
    lines.push(['【此前的压缩记录】', `- 第 ${failure.turn} 轮压缩失败：${failure.errorCode}`].join('\n'));
  }
  return lines.join('\n\n');
}

/**
 * 推理模型的思考同样吃 `max_tokens`：不留思考预算，正文会被饿到 0 字
 * （2026-11-01 实测 deepseek-reasoner：2048 全烧在 reasoning，正文 0 字符 ⇒ `empty_summary`）
 */
export const COMPACTION_REASONING_HEADROOM_TOKENS = 4_096;

/**
 * 摘要调用的输出预算：`summaryMaxTokens` 只限**正文**，请求时另加思考预算
 *
 * 扣掉思考预算后正文不足输出地板（128）就跳过；不套会话预算（`sessionRoom`）—— 摘要存在的理由正是上下文已超预算。
 */
export function planSummaryOutputBudget(params: {
  remainingTokens: number;
  estimatedInputTokens: number;
  summaryMaxTokens: number;
}): { ok: true; maxOutputTokens: number } | { ok: false; reason: 'quota' } {
  const available = params.remainingTokens - params.estimatedInputTokens;
  // 正文连一段都不够写 ⇒ 这一次调用只会吐思考：宁可打住，也别白花一笔
  if (available - COMPACTION_REASONING_HEADROOM_TOKENS < MIN_USABLE_OUTPUT_TOKENS) {
    return { ok: false, reason: 'quota' };
  }
  const requested = params.summaryMaxTokens + COMPACTION_REASONING_HEADROOM_TOKENS;
  return { ok: true, maxOutputTokens: Math.min(requested, available) };
}
