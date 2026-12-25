/**
 * 工具结果的裁剪算法（纯函数：不读时钟、不碰 prisma、不发请求）。
 * 超长正文换成「前 head + 标记 + 后 tail」，总长严格 `head + tailBudget` ⇒ 幂等；按码点切，不拆代理对。
 * 是否落库、写哪些行由驱动层决定（`driver/toolPrune.ts`）。
 */

import { estimateTokensFromText, type CostModel } from '@/agent/context/tokenEstimate';
import { foldSurfaceNodes } from '@/agent/events/sessionProjection';
import type { EventMessage, SessionEvent } from '@/agent/events/sessionEvents';

/** 中段省略标记（代码常量，不进后台配置）：长度会从尾部预算里扣 */
export const TOOL_RESULT_PRUNE_MARKER = '\n\n…（中段省略）…\n\n';

/** 一次裁剪的结果（正文 + 两侧保留的码点数 + 原文规模） */
export interface PrunedToolPayload {
  text: string;
  headChars: number;
  /** 实际保留的尾部码点数 = `tailBudgetChars − 标记长度` */
  tailChars: number;
  originalLength: number;
  originalTokens: number;
}

/**
 * 裁剪一条正文；没超过 `head + tailBudget` 时返回 `null`（不裁、不写行）
 *
 * 总长严格等于 `head + tailBudget`：`tailChars` 由尾部预算减掉标记长度得到。
 */
export function pruneToolResultText(
  payload: string,
  options: { headChars: number; tailBudgetChars: number; costModel: CostModel },
): PrunedToolPayload | null {
  const codePoints = Array.from(payload);
  const target = options.headChars + options.tailBudgetChars;
  if (codePoints.length <= target) return null;

  const markerChars = Array.from(TOOL_RESULT_PRUNE_MARKER).length;
  const tailChars = options.tailBudgetChars - markerChars;
  if (tailChars <= 0) throw new Error('裁剪尾部预算必须大于中段标记长度');

  return {
    text:
      codePoints.slice(0, options.headChars).join('') +
      TOOL_RESULT_PRUNE_MARKER +
      codePoints.slice(-tailChars).join(''),
    headChars: options.headChars,
    tailChars,
    originalLength: codePoints.length,
    originalTokens: estimateTokensFromText(payload, options.costModel),
  };
}

/** 一条待裁剪的工具结果：原行 + 裁剪结果 + 替换用的消息（身份沿用它自己） */
export interface PlannedToolResultPrune {
  original: SessionEvent<'tool/result'>;
  payload: PrunedToolPayload;
  message: EventMessage;
}

/**
 * 扫一遍 active surface，列出所有**需要裁剪**的工具结果
 *
 * 已经是被裁过的行（换行后 ≤ 目标）不会命中 —— 幂等由 `pruneToolResultText` 的长度判定保证。
 */
export function planToolResultPrunes(params: {
  events: readonly SessionEvent[];
  headChars: number;
  tailBudgetChars: number;
  costModel: CostModel;
}): PlannedToolResultPrune[] {
  const planned: PlannedToolResultPrune[] = [];

  // 扫一遍 active surface，列出所有**需要裁剪**的工具结果
  for (const node of foldSurfaceNodes(params.events)) {
    if (node.event.type !== 'tool/result') continue;
    // 折叠只收 surface 行，走到这里类型必然一致；`as` 只为拿到该类型的 `data` 形状
    const original = node.event as SessionEvent<'tool/result'>;
    const block = node.message.content.find((item) => item.type === 'tool-result');
    if (!block) continue;

    // 裁剪工具结果
    const payload = pruneToolResultText(block.content.map((part) => part.text).join(''), params);
    if (!payload) continue;

    const compressionNote = `（压缩：该结果原有 ${payload.originalLength} 字符，现保留前 ${payload.headChars} 与后 ${payload.tailChars}）`;
    // 压缩说明是**我们自己的字面量**，写在不可信围栏之外；与载荷分栏存
    const footnote = [block.footnote, compressionNote]
      .filter((line): line is string => typeof line === 'string' && line.length > 0)
      .join('\n');

    planned.push({
      original,
      payload,
      message: {
        ...node.message,
        content: [{ ...block, content: [{ type: 'text', text: payload.text }], footnote }],
      },
    });
  }

  return planned;
}
