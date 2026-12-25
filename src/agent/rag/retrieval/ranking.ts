import type { IndexedChunk, ScoredChunk } from '@/agent/rag/shared/types';

/** 同分时的确定性顺序：文章更新时间 → 文章 id → 块序号 */
export function compareChunks(left: IndexedChunk, right: IndexedChunk): number {
  const leftUpdatedAt = left.articleUpdatedAt.getTime();
  const rightUpdatedAt = right.articleUpdatedAt.getTime();
  if (leftUpdatedAt !== rightUpdatedAt) return rightUpdatedAt - leftUpdatedAt;

  if (left.articleId !== right.articleId) return left.articleId < right.articleId ? -1 : 1;
  if (left.ordinal !== right.ordinal) return left.ordinal - right.ordinal;
  // id 兜底，保证任何输入都有稳定顺序
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/** 分数降序，同分走 `compareChunks` */
export function compareScoredChunks(left: ScoredChunk, right: ScoredChunk): number {
  if (left.score !== right.score) return right.score - left.score;
  return compareChunks(left.chunk, right.chunk);
}
