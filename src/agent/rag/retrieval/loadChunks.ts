import type { RagStore } from '@/agent/rag/shared/store';
import type { IndexedChunk } from '@/agent/rag/shared/types';
import { decodeVector, type VectorRecord } from '@/agent/rag/retrieval/vector';

const VECTOR_HASH_BATCH_SIZE = 500;

/** 按 FTS 返回的 chunkId 回表；只读已发布且已建索引的文章 */
export async function loadChunksByIds(store: RagStore, chunkIds: readonly string[]): Promise<IndexedChunk[]> {
  if (chunkIds.length === 0) return [];

  const rows = await store.articleChunk.findMany({
    where: {
      id: { in: [...chunkIds] },
      article: { is: { published: true, ragIndexBuildHash: { not: null } } },
    },
    select: {
      id: true,
      ordinal: true,
      sectionIndex: true,
      heading: true,
      text: true,
      termFrequency: true,
      tokenCount: true,
      embeddingHash: true,
      article: { select: { id: true, title: true, updatedAt: true } },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    articleId: row.article.id,
    articleTitle: row.article.title,
    articleUpdatedAt: row.article.updatedAt,
    ordinal: row.ordinal,
    sectionIndex: row.sectionIndex,
    heading: row.heading,
    text: row.text,
    termFrequency: row.termFrequency as Record<string, number>,
    tokenCount: row.tokenCount,
    embeddingHash: row.embeddingHash,
  }));
}

/** 加载向量通道可检索的块；只读已发布、已建索引且有 embeddingHash 的文章。 */
export async function loadSearchableChunks(store: RagStore, excludeArticleId: string | null): Promise<IndexedChunk[]> {
  const rows = await store.articleChunk.findMany({
    where: {
      embeddingHash: { not: null }, // 该块已向量化
      article: {
        is: {
          published: true, // 已发布
          ragIndexBuildHash: { not: null }, // 已完成索引构建
        },
      },
      ...(excludeArticleId === null ? {} : { articleId: { not: excludeArticleId } }),
    },
    select: {
      id: true,
      ordinal: true,
      sectionIndex: true,
      heading: true,
      text: true,
      termFrequency: true,
      tokenCount: true,
      embeddingHash: true,
      article: { select: { id: true, title: true, updatedAt: true } },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    articleId: row.article.id,
    articleTitle: row.article.title,
    articleUpdatedAt: row.article.updatedAt,
    ordinal: row.ordinal,
    sectionIndex: row.sectionIndex,
    heading: row.heading,
    text: row.text,
    termFrequency: row.termFrequency as Record<string, number>,
    tokenCount: row.tokenCount,
    embeddingHash: row.embeddingHash,
  }));
}

/** 按 embeddingHash 批量读向量，并过滤模型、维度与 BLOB 长度。 */
export async function loadSearchableVectors(
  store: RagStore,
  input: { model: string; dimensions: number; excludeArticleId: string | null },
): Promise<VectorRecord[]> {
  const chunks = await loadSearchableChunks(store, input.excludeArticleId);
  // 取chunks中所有有embeddingHash的块，并取出所有的embeddingHash
  const hashes = chunks.map((chunk) => chunk.embeddingHash).filter((hash): hash is string => hash !== null);
  if (hashes.length === 0) return [];

  const vectorsByHash = new Map<string, Float32Array>();

  // 分批进行向量查询
  for (let offset = 0; offset < hashes.length; offset += VECTOR_HASH_BATCH_SIZE) {
    const batch = hashes.slice(offset, offset + VECTOR_HASH_BATCH_SIZE);
    const rows = await store.textEmbedding.findMany({
      where: {
        hash: { in: batch },
        model: input.model, // 只取当前配置的模型
        dimensions: input.dimensions, // 只取当前配置的维度
      },
      select: { hash: true, vector: true },
    });
    for (const row of rows) {
      if (row.vector.byteLength !== input.dimensions * 4) continue;
      vectorsByHash.set(row.hash, decodeVector(row.vector));
    }
  }

  const records: VectorRecord[] = [];
  for (const chunk of chunks) {
    if (chunk.embeddingHash === null) continue;
    const vector = vectorsByHash.get(chunk.embeddingHash);
    if (vector === undefined) continue;
    // 取出chunk和对应的向量
    records.push({ chunk, vector });
  }
  return records;
}
