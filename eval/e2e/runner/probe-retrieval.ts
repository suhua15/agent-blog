/**
 * 端到端评测库的单条检索诊断：打印配置、向量状态与命中标题。
 * 用法：pnpm exec tsx eval/e2e/runner/probe-retrieval.ts "查询"
 */
import 'dotenv/config';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { loadRagEmbeddingConfig } from '@/agent/rag/embedding/config';
import { embedQuery } from '@/agent/rag/embedding/embedder';
import { retrieveChunks } from '@/agent/rag/retrieval/retrieveChunks';

async function main(): Promise<void> {
  const query = process.argv[2] ?? '四个只读工具的当日上限分别是多少？';
  const store = new PrismaClient({
    datasourceUrl: `file:${join(process.cwd(), 'eval/e2e/db/e2e.db')}`,
  });

  try {
    const config = await loadRagEmbeddingConfig(store);
    console.log('config:', {
      enabled: config.enabled,
      model: config.model,
      dimensions: config.dimensions,
      vectorWeight: config.vectorWeight,
      keywordWeight: config.keywordWeight,
      hasKey: config.apiKeyEnc !== null,
    });

    const embedding = await embedQuery(store, query);
    console.log('embedQuery:', embedding.status, embedding.vector?.length ?? 0);

    const result = await retrieveChunks(
      { query, limit: 5, excludeArticleId: null },
      { store },
      { includeHits: true },
    );
    console.log('footnote:', result.footnote);
    for (const hit of result.hits ?? []) {
      console.log(`  ${hit.chunk.heading} :: ${hit.chunk.articleTitle}`);
    }
  } finally {
    await store.$disconnect();
  }
}

void main();
