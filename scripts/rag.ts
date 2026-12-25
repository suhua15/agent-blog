import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildChunks } from '@/agent/rag/chunking/chunkSection';
import {
  DEFAULT_MIN_VECTOR_SIMILARITY,
  DEFAULT_RAG_EMBEDDING_CONFIG,
  loadRagEmbeddingConfig,
  RagEmbeddingConfigError,
  resolveRagEmbeddingApiKey,
} from '@/agent/rag/embedding/config';
import {
  createDashScopeClient,
  EmbeddingRequestError,
} from '@/agent/rag/embedding/dashscopeClient';
import { embedQuery, loadEmbeddingIdentity } from '@/agent/rag/embedding/embedder';
import { fuse } from '@/agent/rag/retrieval/fusion';
import { searchKeywordCandidates } from '@/agent/rag/retrieval/keywordIndex';
import { loadSearchableVectors } from '@/agent/rag/retrieval/loadChunks';
import { bruteForceVectorIndex } from '@/agent/rag/retrieval/vector';
import { fillMissingEmbeddings } from '@/agent/rag/indexing/fillMissingEmbeddings';
import {
  buildFtsTokens,
  dropRagFtsSchema,
  ensureRagFtsSchema,
  readFtsRows,
} from '@/agent/rag/indexing/ftsSchema';
import {
  reindexAll,
  reindexChanged,
  reindexStale,
  type ReindexSummary,
} from '@/agent/rag/indexing/reindex';
import {
  computeIndexSignature,
  computeRagIndexBuildHash,
  normalizeContent,
} from '@/agent/rag/indexing/signature';
import { RAG_QUERY_TOKEN_LIMIT } from '@/agent/rag/shared/limits';
import type { RagIndexStore } from '@/agent/rag/shared/store';
import type { ScoredChunk } from '@/agent/rag/shared/types';
import { tokenize } from '@/agent/rag/tokenize/tokenize';

const ENV_PATH = join(process.cwd(), '.env');

/** 把 .env 加载进 process.env；脚本不经 Next.js 启动，已存在的环境变量优先。 */
function loadEnvFile(): void {
  let text: string;
  try {
    text = readFileSync(ENV_PATH, 'utf8');
  } catch {
    return;
  }

  for (const line of text.split('\n')) {
    const matched = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (matched === null) continue;
    const value = matched[2].trim().replace(/^["']|["']$/g, '');
    if (!process.env[matched[1]]) process.env[matched[1]] = value;
  }
}

const EVAL_QUERIES = [
  '前缀缓存怎么实现',
  'SSE 和 WebSocket 有什么区别',
  'Rust 重写',
  '数据库写锁',
  'MCP 工具调用',
  '上下文压缩',
  '红烧肉怎么做',
  '量子纠缠是什么',
  '如何学习吉他',
  '今天天气怎么样',
] as const;

function formatHits(hits: readonly ScoredChunk[], limit: number): string {
  if (hits.length === 0) return '    (空)';
  return hits
    .slice(0, limit)
    .map(
      (hit, index) =>
        `    ${index + 1}. ${hit.score.toFixed(4)}  《${hit.chunk.articleTitle}》 · ${hit.chunk.heading} (${hit.chunk.articleId})`,
    )
    .join('\n');
}

async function runEval(prisma: RagIndexStore): Promise<void> {
  await ensureRagFtsSchema(prisma);
  console.log(`[rag] eval：${EVAL_QUERIES.length} 条固定查询，limit=5`);

  for (const query of EVAL_QUERIES) {
    const queryTokens = [...new Set(tokenize(query))].slice(0, RAG_QUERY_TOKEN_LIMIT);
    const keywordHits = await searchKeywordCandidates({
      queryTokens,
      limit: 5,
      excludeArticleId: null,
      store: prisma,
    });
    const queryEmbedding = await embedQuery(prisma, query);
    const retrievalConfig = queryEmbedding.config ?? DEFAULT_RAG_EMBEDDING_CONFIG;
    let rawVectorHits: ScoredChunk[] = [];
    let vectorHits: ScoredChunk[] = [];
    let vectorCount = 0;
    let threshold = DEFAULT_MIN_VECTOR_SIMILARITY;

    if (queryEmbedding.status === 'ok') {
      threshold = queryEmbedding.config.minVectorSimilarity;
      const records = await loadSearchableVectors(prisma, {
        model: queryEmbedding.config.model,
        dimensions: queryEmbedding.config.dimensions,
        excludeArticleId: null,
      });
      vectorCount = records.length;
      const index = bruteForceVectorIndex(records);
      rawVectorHits = index.search(queryEmbedding.vector, { limit: 5, minSimilarity: -1 });
      vectorHits = index.search(queryEmbedding.vector, {
        limit: 15,
        minSimilarity: threshold,
      });
    }

    const baseline = fuse({
      vectorHits: [],
      bm25Hits: keywordHits,
      vectorAvailable: false,
      bm25Available: true,
    });
    const mixed = fuse({
      vectorHits,
      bm25Hits: keywordHits,
      vectorAvailable: queryEmbedding.status === 'ok',
      bm25Available: true,
      vectorWeight: retrievalConfig.vectorWeight,
      keywordWeight: retrievalConfig.keywordWeight,
    });

    console.log(`\n[query] ${query}`);
    console.log(
      `  向量状态=${queryEmbedding.status} 向量块=${vectorCount} 阈值=${threshold}` +
        ` 融合=${retrievalConfig.vectorWeight}/${retrievalConfig.keywordWeight}` +
        ` MMR=${retrievalConfig.mmrRelevanceWeight}/${retrievalConfig.mmrDiversityWeight}`,
    );
    console.log('  关键词原始：\n' + formatHits(keywordHits, 5));
    console.log('  向量原始：\n' + formatHits(rawVectorHits, 5));
    console.log('  阶段 1（关键词）：\n' + formatHits(baseline, 5));
    console.log('  混合：\n' + formatHits(mixed, 5));
  }
}

async function runReindex(prisma: RagIndexStore, command: string): Promise<ReindexSummary> {
  if (command === '--all') return reindexAll(prisma);
  if (command === '--stale') return reindexStale(prisma);
  if (command === '--changed') return reindexChanged(prisma);
  throw new Error(`未知 reindex 参数：${command}`);
}

async function main(): Promise<void> {
  loadEnvFile();
  const command = process.argv[2] ?? '';
  const { prisma } = await import('@/lib/prisma');

  try {
    if (command === 'ensure-fts') {
      await ensureRagFtsSchema(prisma);
      console.log('[rag] chunk_fts 已就绪');
      return;
    }

    if (command === 'drop-fts') {
      await dropRagFtsSchema(prisma);
      console.log('[rag] chunk_fts 已删除；迁移后跑 ensure-fts');
      return;
    }

    if (command === 'reindex') {
      const summary = await runReindex(prisma, process.argv[3] ?? '--stale');
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    if (command === 'fill-missing') {
      const summary = await fillMissingEmbeddings(prisma);
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    if (command === 'cache' && process.argv[3] === '--prune') {
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const result = await prisma.textEmbedding.deleteMany({
        where: { createdAt: { lt: cutoff }, chunks: { none: {} } },
      });
      console.log(JSON.stringify({ deleted: result.count }, null, 2));
      return;
    }

    if (command === 'stats') {
      await ensureRagFtsSchema(prisma);
      const [publishedArticles, chunks, ftsRows, embeddings, missingEmbedding, staleArticles] =
        await Promise.all([
          prisma.article.count({ where: { published: true } }),
          prisma.articleChunk.count(),
          prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*) AS "count" FROM "chunk_fts"`,
          prisma.textEmbedding.count(),
          prisma.articleChunk.count({ where: { embeddingHash: null } }),
          prisma.article.count({ where: { published: true, ragIndexBuildHash: null } }),
        ]);
      console.log(
        JSON.stringify(
          {
            publishedArticles,
            chunks,
            ftsRows: Number(ftsRows[0]?.count ?? 0),
            embeddings,
            missingEmbedding,
            staleArticles,
          },
          null,
          2,
        ),
      );
      return;
    }

    if (command === 'verify') {
      await ensureRagFtsSchema(prisma);
      const signature = computeIndexSignature();
      const identity = await loadEmbeddingIdentity(prisma);
      const articles = await prisma.article.findMany({
        where: { published: true },
        orderBy: { slug: 'asc' },
        select: { id: true, slug: true, title: true, content: true, ragIndexBuildHash: true },
      });
      let mismatches = 0;

      for (const article of articles) {
        const hash = computeRagIndexBuildHash({
          signature,
          model: identity.model,
          dimensions: identity.dimensions,
          title: article.title,
          content: normalizeContent(article.content),
        });
        if (hash !== article.ragIndexBuildHash) {
          mismatches += 1;
          console.log(`[hash] ${article.slug}: ${article.ragIndexBuildHash ?? 'null'} -> ${hash}`);
          continue;
        }

        const chunks = await prisma.articleChunk.findMany({
          where: { articleId: article.id },
          orderBy: { ordinal: 'asc' },
          select: { id: true, headingPath: true, text: true },
        });
        let articleMismatch = false;
        const expectedChunkCount = buildChunks(
          article.title,
          normalizeContent(article.content),
        ).length;
        if (chunks.length !== expectedChunkCount) {
          articleMismatch = true;
          console.log(`[chunks] ${article.slug}: 期望 ${expectedChunkCount} 块，实际 ${chunks.length} 块`);
        }
        const expected = chunks.map((chunk) => ({
          id: chunk.id,
          tokens: buildFtsTokens({ title: article.title, headingPath: chunk.headingPath, text: chunk.text }),
        }));
        const current = await readFtsRows(prisma, article.id);
        const currentByChunkId = new Map(current.map((row) => [row.chunkId, row.tokens]));
        const consistent =
          current.length === expected.length &&
          expected.every((row) => currentByChunkId.get(row.id) === row.tokens);
        if (!consistent) {
          articleMismatch = true;
          console.log(`[fts] ${article.slug}: 期望 ${expected.length} 行，实际 ${current.length} 行`);
        }
        if (articleMismatch) mismatches += 1;
      }

      console.log(mismatches === 0 ? '[rag] 索引一致' : `[rag] 发现 ${mismatches} 篇文章不一致`);
      if (mismatches > 0) process.exitCode = 1;
      return;
    }

    if (command === 'eval') {
      await runEval(prisma);
      return;
    }

    if (command === 'check') {
      try {
        const config = await loadRagEmbeddingConfig(prisma);
        const apiKey = resolveRagEmbeddingApiKey(config);
        if (apiKey === null) {
          console.error('[rag] embedding 未配置：请先在后台保存 Key');
          process.exitCode = 1;
          return;
        }

        const client = createDashScopeClient({
          baseUrl: config.baseUrl,
          model: config.model,
          dimensions: config.dimensions,
          apiKey,
          timeoutMs: 5_000,
          retry: false,
        });
        const startedAtMs = Date.now();
        const vectors = await client.embed(['RAG embedding check'], 'query');
        console.log(
          JSON.stringify(
            {
              provider: config.provider,
              model: config.model,
              dimensions: config.dimensions,
              latencyMs: Date.now() - startedAtMs,
              vectorLength: vectors[0]?.length ?? 0,
            },
            null,
            2,
          ),
        );
      } catch (error) {
        const code =
          error instanceof EmbeddingRequestError || error instanceof RagEmbeddingConfigError
            ? error.code
            : 'unknown';
        console.error(`[rag] embedding check 失败：${code}`);
        process.exitCode = 1;
      }
      return;
    }

    console.error(
      '用法：tsx scripts/rag.ts <ensure-fts|drop-fts|reindex --all|--stale|--changed|fill-missing|cache --prune|stats|verify|check|eval>',
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('[rag] 失败:', error);
  process.exitCode = 1;
});
