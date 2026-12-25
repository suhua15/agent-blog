import type { IndexedChunk, ScoredChunk } from '@/agent/rag/shared/types';
import { tokenize } from '@/agent/rag/tokenize/tokenize';

// 相关度与多样性的独立权重，不要和融合的 0.7 / 0.3 共用
export const MMR_RELEVANCE_WEIGHT = 0.7;
export const MMR_DIVERSITY_WEIGHT = 0.3;
export const MMR_MAX_PER_SECTION = 2;

/** 正文 token 的 Jaccard；两边都空记 0，避免除零 */
function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 0;

  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  return intersection / (left.size + right.size - intersection);
}

/** 同节判定键：文章 id + 小节序号 */
function sectionKey(chunk: IndexedChunk): string {
  return `${chunk.articleId}:${chunk.sectionIndex}`;
}

/**
 * 从已按相关度排序的候选中逐步选「相关度 − 与已选的最大 Jaccard」最高的块。
 * 同节上限先按 maxPerSection，候选被挡满时逐档放宽，直到选满或没有候选。
 */
export function mmrSelect(input: {
  candidates: readonly ScoredChunk[];
  limit: number;
  relevanceWeight: number;
  diversityWeight: number;
  maxPerSection: number;
}): IndexedChunk[] {
  if (input.limit <= 0 || input.candidates.length === 0) return [];

  // candidates 必须已按 compareScoredChunks 排序；本函数只选择，不再排序
  const remaining = [...input.candidates];
  // 每个候选的正文 token 只切一次；标题 / headingPath 不参与相似度
  const tokenSets = new Map<string, ReadonlySet<string>>();
  for (const candidate of remaining) {
    tokenSets.set(candidate.chunk.id, new Set(tokenize(candidate.chunk.text)));
  }

  const selected: IndexedChunk[] = [];
  const selectedTokenSets: ReadonlySet<string>[] = [];

  // 同节计数
  const sectionCounts = new Map<string, number>();
  // 同节上限先按 maxPerSection；全被挡住时才逐档放宽
  let sectionLimit = Math.max(1, input.maxPerSection);

  while (selected.length < input.limit && remaining.length > 0) {
    let bestIndex = -1;
    let bestScore = -Infinity;

    for (let index = 0; index < remaining.length; index += 1) {
      const candidate = remaining[index];
      const key = sectionKey(candidate.chunk);

      // 同节上限已满，跳过
      if ((sectionCounts.get(key) ?? 0) >= sectionLimit) continue;

      const tokens = tokenSets.get(candidate.chunk.id);
      if (tokens === undefined) continue;

      let maxSimilarity = 0;

      // 计算与已选项的最大重复度，选第一条时，selectedTokenSets为空，maxSimilarity为0，故而第一条必定入选
      for (const selectedTokens of selectedTokenSets) {
        maxSimilarity = Math.max(maxSimilarity, jaccard(tokens, selectedTokens));
      }

      // MMR = 0.7 * 与提问的相关性 - 0.3 * 与已选项的最大重复度
      const score = input.relevanceWeight * candidate.score - input.diversityWeight * maxSimilarity;
      // 候选已排序；只有严格更高才替换，同分保留更靠前的
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }

    if (bestIndex < 0) {
      // 所有候选都已选，但还继续，就说明被同节上限挡住还没选满：放宽一档再找；没有候选就结束
      sectionLimit += 1;
      if (sectionLimit > input.candidates.length) break;
      continue;
    }

    // 从 remaining 移除被选中的块，并记录它的正文 token 与同节计数
    const [chosen] = remaining.splice(bestIndex, 1);
    selected.push(chosen.chunk);

    const tokens = tokenSets.get(chosen.chunk.id);
    if (tokens !== undefined) selectedTokenSets.push(tokens);

    const key = sectionKey(chosen.chunk);
    sectionCounts.set(key, (sectionCounts.get(key) ?? 0) + 1);
  }

  return selected;
}
