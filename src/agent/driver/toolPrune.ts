/**
 * 工具结果裁剪的**落库入口**（把纯函数的规划写成两行事件，一步一条结果）
 *
 * 它只做三件事：读当前日志 → 规划 → 一条事务写「审计行 + 替换行」；不调模型、不碰额度。
 * 返回的 `pruned` 是**成功写入**的替换条数 —— 只有它 > 0 才允许重建内存消息，否则内存与库会分叉。
 */

import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import type { CostModel } from '@/agent/context/tokenEstimate';
import { planToolResultPrunes } from '@/agent/events/toolResultPrune';
import { buildToolResultPruneAuditEvent, buildToolResultReplacementEvent } from '@/agent/events/sessionEventBuilders';
import { writeSessionEvents } from '@/agent/events/writer';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import { loadSessionEvents } from '@/agent/session/readModels';

export interface ToolPruneOutcome {
  /** **成功写入**的替换条数（写失败 = 0）：只有它 > 0 才重建内存消息 */
  pruned: number;
  /** 落库行数 = 2 × pruned（每条：审计行 + 替换行） */
  rowsWritten: number;
}

// 裁剪工具结果并落库
export async function runToolPrune(params: {
  sessionId: string;
  headChars: number;
  tailBudgetChars: number;
  costModel: CostModel;
}): Promise<ToolPruneOutcome> {
  // 读取当前会话的所有日志
  const events = await loadSessionEvents(params.sessionId);

  // 过滤出需要裁剪的工具结果事件并进行裁剪，返回裁剪结果
  const planned = planToolResultPrunes({
    events,
    headChars: params.headChars,
    tailBudgetChars: params.tailBudgetChars,
    costModel: params.costModel,
  });
  if (planned.length === 0) return { pruned: 0, rowsWritten: 0 };

  const time = Date.now();
  const rows: SessionEventInput[] = [];
  for (const item of planned) {
    rows.push(
      buildToolResultPruneAuditEvent({
        original: item.original,
        time,
        shadowedTokenCount: item.payload.originalTokens,
      }),
    );
    rows.push(buildToolResultReplacementEvent({ original: item.original, message: item.message, time }));
  }

  try {
    // 裁剪结果入库
    const outcome = await runWithWriteRetry('pruneToolResults', () =>
      prisma.$transaction((tx) => writeSessionEvents(tx, params.sessionId, rows), { timeout: 10_000 }),
    );
    // 整批要么全落、要么全不落；`accepted` 只可能因重投去重而变少（新 id 不会），仍按整批判定
    if (outcome.accepted !== rows.length) return { pruned: 0, rowsWritten: 0 };
    return { pruned: planned.length, rowsWritten: outcome.accepted };
  } catch (error) {
    console.warn('[Ask Compaction] 工具结果裁剪写入失败，下一步重试', { sessionId: params.sessionId, error });
    return { pruned: 0, rowsWritten: 0 };
  }
}
