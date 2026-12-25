import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import { buildChunks } from '@/agent/rag/chunking/chunkSection';
import { embedChunks, type EmbeddableChunk } from '@/agent/rag/embedding/embedChunks';
import { EmbeddingRequestError } from '@/agent/rag/embedding/dashscopeClient';
import { loadEmbeddingIdentity, loadEmbeddingRuntime, type EmbeddingRuntime } from '@/agent/rag/embedding/embedder';
import {
  buildFtsTokens,
  deleteFtsByArticle,
  ensureRagFtsSchema,
  readFtsRows,
  writeFtsRows,
} from '@/agent/rag/indexing/ftsSchema';
import { withArticleLock } from '@/agent/rag/indexing/reindexLock';
import { computeIndexSignature, computeRagIndexBuildHash, normalizeContent } from '@/agent/rag/indexing/signature';
import type { RagIndexStore } from '@/agent/rag/shared/store';
import { tokenize } from '@/agent/rag/tokenize/tokenize';
import { runWithWriteRetry } from '@/lib/retryableWrite';

export type ReindexStatus = 'reindexed' | 'repaired' | 'unchanged' | 'deleted' | 'missing';

export interface ReindexResult {
  status: ReindexStatus;
}

/** 按文章重写块与 FTS；同一文章进程内串行 */
export async function reindexArticle(articleId: string, deps: { store: RagIndexStore }): Promise<ReindexResult> {
  return withArticleLock(articleId, () => reindexArticleCore(articleId, deps));
}

/** 在 hash 命中时修正 FTS 行；块数不对则要求重建。 */
async function repairFtsIfNeeded(
  article: { id: string; title: string },
  content: string,
  store: RagIndexStore,
): Promise<'repaired' | 'unchanged' | 'needsRebuild'> {
  const chunks = await store.articleChunk.findMany({
    where: { articleId: article.id },
    orderBy: { ordinal: 'asc' },
    select: { id: true, headingPath: true, text: true },
  });
  // 块数不对，要求重建
  if (chunks.length !== buildChunks(article.title, content).length) return 'needsRebuild';

  // 检查 FTS 行（chunkId -> tokens）是否一致：用现有块算期望FTS行 vs 库表里当前的FTS行
  const expected = chunks.map((chunk) => ({
    id: chunk.id,
    tokens: buildFtsTokens({ title: article.title, headingPath: chunk.headingPath, text: chunk.text }),
  }));
  // 从库表读当前的 FTS 行
  const current = await readFtsRows(store, article.id);
  // 构造当前 FTS 行的映射：chunkId -> tokens
  const currentByChunkId = new Map(current.map((row) => [row.chunkId, row.tokens]));
  const consistent =
    current.length === expected.length && expected.every((row) => currentByChunkId.get(row.id) === row.tokens);
  // 一致，无需修复
  if (consistent) return 'unchanged';

  // 不一致，需要修复
  // 写入新的 FTS 行
  await store.$transaction(async (tx) => {
    await writeFtsRows(tx, article.id, expected);
  });
  return 'repaired';
}

/** 把文章块写入向量缓存；失败只记日志，不回滚已写入的块与 FTS。 */
async function embedArticleChunks(
  article: { id: string; title: string },
  chunks: readonly EmbeddableChunk[],
  store: RagIndexStore,
  runtime: EmbeddingRuntime | null,
): Promise<void> {
  if (runtime === null || chunks.length === 0) return;
  try {
    await embedChunks(chunks, { store, runtime });
  } catch (error) {
    console.error('[RAG] 文章向量化失败:', error instanceof EmbeddingRequestError ? error.code : 'unknown');
  }
}

async function reindexArticleCore(articleId: string, deps: { store: RagIndexStore }): Promise<ReindexResult> {
  const { store } = deps;
  await ensureRagFtsSchema(store);

  const article = await store.article.findUnique({
    where: { id: articleId },
    select: { id: true, title: true, content: true, published: true, ragIndexBuildHash: true },
  });
  if (article === null) return { status: 'missing' };

  // 未发布，直接删除索引
  if (!article.published) {
    await runWithWriteRetry('rag.deleteArticleIndex', () =>
      store.$transaction(async (tx) => {
        await tx.article.update({
          where: { id: articleId },
          data: { ragIndexBuildHash: null, chunks: { deleteMany: {} } },
        });
        await deleteFtsByArticle(tx, articleId);
      }),
    );
    return { status: 'deleted' };
  }

  // 全局指纹：将【切块规则和切块算法】压成一个指纹
  // 把当前这套切块/切词/领域词/停用词/FTS 规则和样本行为压成一个全局指纹，供文章构建 hash 使用
  const signature = computeIndexSignature();
  const content = normalizeContent(article.content);

  const identity = await loadEmbeddingIdentity(store);
  const runtime = await loadEmbeddingRuntime(store);

  // 文章级指纹：将【全局指纹、文章的标题和正文】压成一个指纹
  // 标明【文章当前的块和 FTS，是不是按这套规则、这个标题和正文建出来的】
  const hash = computeRagIndexBuildHash({
    signature,
    model: identity.model,
    dimensions: identity.dimensions,
    title: article.title,
    content,
  });

  // 索引一致，只看是否要修 FTS 行与缺失向量
  if (article.ragIndexBuildHash === hash) {
    const result = await repairFtsIfNeeded(article, content, store);
    if (result !== 'needsRebuild') {
      const chunks = await store.articleChunk.findMany({
        where: { articleId },
        select: { id: true, headingPath: true, text: true },
      });
      await embedArticleChunks(
        article,
        chunks.map((chunk) => ({ ...chunk, articleTitle: article.title })),
        store,
        runtime,
      );
      return { status: result };
    }
  }

  // 切块
  const drafts = buildChunks(article.title, content);
  // 逐块算词频和 FTS token
  const chunkRows = drafts.map((draft) => {
    const tokens = tokenize(`${article.title}\n${draft.headingPath}\n${draft.text}`);
    const termFrequency: Record<string, number> = {};
    for (const token of tokens) {
      termFrequency[token] = (termFrequency[token] ?? 0) + 1;
    }
    return {
      id: randomUUID(),
      ordinal: draft.ordinal,
      sectionIndex: draft.sectionIndex,
      heading: draft.heading,
      headingPath: draft.headingPath,
      text: draft.text,
      termFrequency,
      tokenCount: tokens.length,
      tokens: tokens.join(' '),
    };
  });

  await runWithWriteRetry('rag.reindexArticle', () =>
    store.$transaction(async (tx) => {
      const current = await tx.article.findUnique({
        where: { id: articleId },
        select: { title: true, content: true, published: true },
      });
      if (
        current === null ||
        !current.published ||
        current.title !== article.title ||
        normalizeContent(current.content) !== content
      ) {
        throw new Error(`article changed during reindex: ${articleId}`);
      }

      await tx.article.update({
        where: { id: articleId },
        data: {
          chunks: {
            deleteMany: {}, // 先删这篇文章的所有旧 chunk
            create: chunkRows.map((row) => ({
              id: row.id,
              ordinal: row.ordinal,
              sectionIndex: row.sectionIndex,
              heading: row.heading,
              headingPath: row.headingPath,
              text: row.text,
              termFrequency: row.termFrequency as Prisma.InputJsonValue,
              tokenCount: row.tokenCount,
            })),
          },
        },
      });
      await writeFtsRows(
        tx,
        articleId,
        chunkRows.map((row) => ({ id: row.id, tokens: row.tokens })),
      );
      await tx.article.update({
        where: { id: articleId },
        data: { ragIndexBuildHash: hash },
      });
    }),
  );

  await embedArticleChunks(
    article,
    chunkRows.map((row) => ({
      id: row.id,
      articleTitle: article.title,
      headingPath: row.headingPath,
      text: row.text,
    })),
    store,
    runtime,
  );

  return { status: 'reindexed' };
}
