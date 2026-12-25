import type { ScoredChunk } from '@/agent/rag/shared/types';

/**
 * 按 chunk id 合并两路候选，同一 id 的分数相加。
 * 输入必须是**已归一化、已乘权重**的分数；不要直接相加原始 BM25 与余弦。
 */
export function mergeCandidates(
  left: readonly ScoredChunk[],
  right: readonly ScoredChunk[],
): ScoredChunk[] {
  // key 是 chunk id；同一 id 只保留一条，分数累加
  const merged = new Map<string, ScoredChunk>();

  for (const hit of [...left, ...right]) {
    const existing = merged.get(hit.chunk.id);
    if (existing === undefined) {
      merged.set(hit.chunk.id, { chunk: hit.chunk, score: hit.score });
    } else {
      // 同一条在两路都出现：两路的加权分相加
      existing.score += hit.score;
    }
  }

  return [...merged.values()];
}
