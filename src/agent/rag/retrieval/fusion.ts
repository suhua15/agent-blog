import { mergeCandidates } from '@/agent/rag/retrieval/candidates';
import { compareScoredChunks } from '@/agent/rag/retrieval/ranking';
import type { ScoredChunk } from '@/agent/rag/shared/types';

export const FUSION_VECTOR_WEIGHT = 0.7;
export const FUSION_KEYWORD_WEIGHT = 0.3;

/** 单条通道内的 min-max；单候选 / 全相等记 1，不能记 0 */
export function normalizeMinMax(scores: readonly number[]): number[] {
  if (scores.length === 0) return [];

  const min = Math.min(...scores);
  const max = Math.max(...scores);
  if (max === min) return scores.map(() => 1);

  return scores.map((score) => (score - min) / (max - min));
}

/**
 * 两路各自归一化后按权重相加；某一路不可用或为空时，另一路权重取 1.0。
 * 向量分数先 clamp 到 0，避免负余弦把候选区间拉歪。
 */
export function fuse(input: {
  vectorHits: readonly ScoredChunk[];
  bm25Hits: readonly ScoredChunk[];
  vectorAvailable: boolean;
  bm25Available: boolean;
  /** 两路都有结果时的向量权重；缺省走常量 */
  vectorWeight?: number;
  /** 两路都有结果时的关键词权重；缺省走常量 */
  keywordWeight?: number;
}): ScoredChunk[] {
  // 不可用或为空都按“这一路没有”处理
  const vectorUsable = input.vectorAvailable && input.vectorHits.length > 0;
  const keywordUsable = input.bm25Available && input.bm25Hits.length > 0;
  if (!vectorUsable && !keywordUsable) return [];

  // 只剩一路时权重 1.0；两路都在才用配置权重（默认 0.7 / 0.3）
  const vectorWeight = vectorUsable
    ? keywordUsable
      ? (input.vectorWeight ?? FUSION_VECTOR_WEIGHT)
      : 1
    : 0;
  const keywordWeight = keywordUsable
    ? vectorUsable
      ? (input.keywordWeight ?? FUSION_KEYWORD_WEIGHT)
      : 1
    : 0;

  // 两路各自归一化，不能拼成一个数组算 min/max
  // 负余弦先 clamp 到 0，再参与 min-max
  const vectorNorms = vectorUsable
    ? normalizeMinMax(input.vectorHits.map((hit) => Math.max(0, hit.score)))
    : [];
  const keywordNorms = keywordUsable
    ? normalizeMinMax(input.bm25Hits.map((hit) => hit.score))
    : [];

  const weightedVectorHits: ScoredChunk[] = vectorUsable
    ? input.vectorHits.map((hit, index) => ({
        chunk: hit.chunk,
        score: vectorNorms[index] * vectorWeight,
      }))
    : [];
  const weightedKeywordHits: ScoredChunk[] = keywordUsable
    ? input.bm25Hits.map((hit, index) => ({
        chunk: hit.chunk,
        score: keywordNorms[index] * keywordWeight,
      }))
    : [];

  // 先归一化、乘权重，再按 id 相加；缺失的一路自然是 0
  return mergeCandidates(weightedVectorHits, weightedKeywordHits).sort(compareScoredChunks);
}
