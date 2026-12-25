import type { RagStore } from '@/agent/rag/shared/store';
import {
  embedChunks,
  type EmbedChunksSummary,
  type EmbedProgress,
} from '@/agent/rag/embedding/embedChunks';
import { loadEmbeddingRuntime, type EmbeddingRuntime } from '@/agent/rag/embedding/embedder';

const EMPTY_SUMMARY: EmbedChunksSummary = {
  cachedChunks: 0,
  embeddedChunks: 0,
  failedChunks: 0,
};

/** 补向量结果；skipped 表示 runtime 不可用（未启用 / 无 Key / Key 解不开），一块都没处理。 */
export type FillMissingEmbeddingsResult = EmbedChunksSummary & { skipped: boolean };

/** 填充缺失的 embeddingHash；只处理已发布且已建索引的块，缓存命中不调 API。 */
export async function fillMissingEmbeddings(
  store: RagStore,
  runtime?: EmbeddingRuntime | null,
  onProgress?: (progress: EmbedProgress) => void,
): Promise<FillMissingEmbeddingsResult> {
  const activeRuntime = runtime === undefined ? await loadEmbeddingRuntime(store) : runtime;
  // 不能用「0 个块」代替：调用方要能区分「跳过」与「跑完但没块可写」，前者不该显示成重建成功
  if (activeRuntime === null) return { ...EMPTY_SUMMARY, skipped: true };

  const rows = await store.articleChunk.findMany({
    where: { embeddingHash: null },
    select: {
      id: true,
      headingPath: true,
      text: true,
      article: {
        select: { title: true, published: true, ragIndexBuildHash: true },
      },
    },
  });

  const chunks = rows
    .filter((row) => row.article.published && row.article.ragIndexBuildHash !== null)
    .map((row) => ({
      id: row.id,
      articleTitle: row.article.title,
      headingPath: row.headingPath,
      text: row.text,
    }));

  return { ...(await embedChunks(chunks, { store, runtime: activeRuntime, onProgress })), skipped: false };
}
