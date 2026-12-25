import { compareScoredChunks } from '@/agent/rag/retrieval/ranking';
import type { IndexedChunk, ScoredChunk } from '@/agent/rag/shared/types';

/** 一个块与它的已解码向量。 */
export interface VectorRecord {
  chunk: IndexedChunk;
  vector: Float32Array;
}

export interface VectorSearchOptions {
  /** 返回条数上限 */
  limit: number;
  /** 原始余弦下限，过滤发生在排序与归一化之前 */
  minSimilarity: number;
}

/** 向量索引接缝；当前只有暴力实现，将来可换 sqlite-vec。 */
export interface VectorIndex {
  search(query: Float32Array, options: VectorSearchOptions): ScoredChunk[];
}

/** SQLite BLOB 的 byteOffset 不保证 4 字节对齐，复制后再建 Float32Array。 */
export function decodeVector(buffer: Uint8Array): Float32Array {
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  return new Float32Array(copy.buffer);
}

/** 余弦相似度；点积 / 两个向量的模长的乘积 */
export function cosineSimilarity(left: Float32Array, right: Float32Array): number {
  if (left.length !== right.length) return 0;

  let dot = 0;
  let leftNorm = 0; // 向量left的平方之和
  let rightNorm = 0; // 向量right的平方之和，模长 = 平方之和的开根号
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }

  const denominator = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  return denominator === 0 ? 0 : dot / denominator;
}

/** 全量暴力余弦；先过滤原始分数，再按分数降序取前 limit 条。 */
export function bruteForceVectorIndex(records: readonly VectorRecord[]): VectorIndex {
  return {
    search(query, options) {
      if (options.limit <= 0) return [];

      const hits: ScoredChunk[] = [];
      for (const record of records) {
        const score = cosineSimilarity(query, record.vector);
        if (score < options.minSimilarity) continue;
        hits.push({ chunk: record.chunk, score });
      }

      return hits.sort(compareScoredChunks).slice(0, options.limit);
    },
  };
}
