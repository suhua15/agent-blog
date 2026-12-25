import { Prisma } from '@/generated/prisma/client';
import { countMatchedTokens, requiredMatchedTokenCount } from '@/agent/rag/retrieval/coverage';
import { loadChunksByIds } from '@/agent/rag/retrieval/loadChunks';
import { compareScoredChunks } from '@/agent/rag/retrieval/ranking';
import type { RagStore } from '@/agent/rag/shared/store';
import type { ScoredChunk } from '@/agent/rag/shared/types';

/** FTS5 召回候选，回表后做 2-token 下界，返回最多 `limit × 3` 条 */
export async function searchKeywordCandidates(input: {
  queryTokens: readonly string[];
  limit: number;
  excludeArticleId: string | null;
  store: RagStore;
}): Promise<ScoredChunk[]> {
  if (input.queryTokens.length === 0) return [];

  // 匹配单个双引号："，并用两个双引号代替，同时最外层再包个双引号
  const quoted = input.queryTokens.map((token) => `"${token.replace(/"/g, '""')}"`);

  // 两个关键词直接用AND（关键词检索的时候至少要同时命中两个，避免噪音词混入）
  const matchQuery =
    quoted.length === 1 ? quoted[0] : quoted.length === 2 ? `${quoted[0]} AND ${quoted[1]}` : quoted.join(' OR ');

  // 排除指定文章的候选
  const excludeClause =
    input.excludeArticleId === null ? Prisma.empty : Prisma.sql`AND "articleId" <> ${input.excludeArticleId}`;

  // 先按 bm25 截断再过滤覆盖度：实测上限提到 2000 对分数零变化，被截掉的块过不了下界
  const candidateLimit = Math.max(input.limit * 10, 50);
  const rows = await input.store.$queryRaw<Array<{ chunkId: string; keywordScore: number }>>`
    SELECT "chunkId", -bm25("chunk_fts") AS "keywordScore"
    FROM "chunk_fts"
    WHERE "chunk_fts" MATCH ${matchQuery}
    ${excludeClause}
    ORDER BY "keywordScore" DESC
    LIMIT ${candidateLimit}
  `;

  const chunks = await loadChunksByIds(
    input.store,
    rows.map((row) => row.chunkId),
  );
  const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  const requiredMatches = requiredMatchedTokenCount(input.queryTokens.length);
  const hits: ScoredChunk[] = [];

  for (const row of rows) {
    const chunk = byId.get(row.chunkId);
    if (chunk === undefined) continue;
    // 检查 chunk 中包含查询 token 的数量
    if (countMatchedTokens(chunk.termFrequency, input.queryTokens) < requiredMatches) continue;
    hits.push({ chunk, score: Number(row.keywordScore) });
  }

  return hits.sort(compareScoredChunks).slice(0, input.limit * 3);
}
