import { loadEmbeddingIdentity } from '@/agent/rag/embedding/embedder';
import { ensureRagFtsSchema } from '@/agent/rag/indexing/ftsSchema';
import {
  computeIndexSignature,
  computeRagIndexBuildHash,
  normalizeContent,
} from '@/agent/rag/indexing/signature';
import { reindexArticle, type ReindexResult } from '@/agent/rag/indexing/indexArticle';
import type { RagIndexStore } from '@/agent/rag/shared/store';

export interface ReindexProgress {
  processedArticles: number;
  totalArticles: number;
  articleId: string | null;
}

export interface ReindexSummary {
  scanned: number;
  reindexed: number;
  repaired: number;
  unchanged: number;
  deleted: number;
  missing: number;
}

function createSummary(): ReindexSummary {
  return { scanned: 0, reindexed: 0, repaired: 0, unchanged: 0, deleted: 0, missing: 0 };
}

function recordResult(summary: ReindexSummary, result: ReindexResult): void {
  summary.scanned += 1;
  summary[result.status] += 1;
}

/** 处理全部已发布文章；hash 命中时只补缺失的 FTS 行 */
export async function reindexAll(
  store: RagIndexStore,
  options: { onProgress?: (progress: ReindexProgress) => void } = {},
): Promise<ReindexSummary> {
  await ensureRagFtsSchema(store);
  const articles = await store.article.findMany({
    where: { published: true },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  const summary = createSummary();
  options.onProgress?.({ processedArticles: 0, totalArticles: articles.length, articleId: null });
  for (const article of articles) {
    recordResult(summary, await reindexArticle(article.id, { store }));
    options.onProgress?.({
      processedArticles: summary.scanned,
      totalArticles: articles.length,
      articleId: article.id,
    });
  }
  return summary;
}

/** 只处理 ragIndexBuildHash 为 null 的文章 */
export async function reindexStale(store: RagIndexStore): Promise<ReindexSummary> {
  await ensureRagFtsSchema(store);
  const articles = await store.article.findMany({
    where: { published: true, ragIndexBuildHash: null },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  const summary = createSummary();
  for (const article of articles) {
    recordResult(summary, await reindexArticle(article.id, { store }));
  }
  return summary;
}

/** 只重建 hash 不一致的文章；FTS 缺失由 verify / reindex --all 处理 */
export async function reindexChanged(store: RagIndexStore): Promise<ReindexSummary> {
  await ensureRagFtsSchema(store);
  const signature = computeIndexSignature();
  const identity = await loadEmbeddingIdentity(store);
  const articles = await store.article.findMany({
    where: { published: true },
    select: { id: true, title: true, content: true, ragIndexBuildHash: true },
    orderBy: { id: 'asc' },
  });
  const summary = createSummary();
  for (const article of articles) {
    const hash = computeRagIndexBuildHash({
      signature,
      model: identity.model,
      dimensions: identity.dimensions,
      title: article.title,
      content: normalizeContent(article.content),
    });
    if (article.ragIndexBuildHash === hash) {
      summary.scanned += 1;
      summary.unchanged += 1;
      continue;
    }
    recordResult(summary, await reindexArticle(article.id, { store }));
  }
  return summary;
}
