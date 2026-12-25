import { ensureRagFtsSchema } from '@/agent/rag/indexing/ftsSchema';
import { DEFAULT_RAG_EMBEDDING_CONFIG } from '@/agent/rag/embedding/config';
import { embedQuery } from '@/agent/rag/embedding/embedder';
import { fuse } from '@/agent/rag/retrieval/fusion';
import { loadSearchableVectors } from '@/agent/rag/retrieval/loadChunks';
import { bruteForceVectorIndex } from '@/agent/rag/retrieval/vector';
import { RAG_QUERY_TOKEN_LIMIT } from '@/agent/rag/shared/limits';
import { searchKeywordCandidates } from '@/agent/rag/retrieval/keywordIndex';
import { MMR_MAX_PER_SECTION, mmrSelect } from '@/agent/rag/retrieval/mmr';
import { buildSnippet, formatSearchResult } from '@/agent/rag/retrieval/searchResult';
import type { RagStore } from '@/agent/rag/shared/store';
import type { DegradedReason, RetrievedHit, ScoredChunk } from '@/agent/rag/shared/types';
import { tokenize } from '@/agent/rag/tokenize/tokenize';

/**
 * 关键词 + 向量两路召回；向量不可用时退纯关键词，不抛错。
 * `includeHits` 供评测使用：多返回结构化命中，免去解析展示文本。
 */
export async function retrieveChunks(
  params: { query: string; limit: number; excludeArticleId: string | null },
  deps: { store: RagStore },
  options?: { includeHits?: boolean },
): Promise<{ content: string; footnote: string | null; hits?: RetrievedHit[] }> {
  await ensureRagFtsSchema(deps.store);
  const queryTokens = [...new Set(tokenize(params.query))].slice(0, RAG_QUERY_TOKEN_LIMIT);

  const keywordHits = await searchKeywordCandidates({
    queryTokens,
    limit: params.limit,
    excludeArticleId: params.excludeArticleId,
    store: deps.store,
  });

  const queryEmbedding = await embedQuery(deps.store, params.query);
  const retrievalConfig = queryEmbedding.config ?? DEFAULT_RAG_EMBEDDING_CONFIG;
  let vectorHits: ScoredChunk[] = [];
  let degraded: DegradedReason | null = null;
  let vectorAvailable = false;

  if (queryEmbedding.status === 'ok') {
    try {
      const records = await loadSearchableVectors(deps.store, {
        model: queryEmbedding.config.model,
        dimensions: queryEmbedding.config.dimensions,
        excludeArticleId: params.excludeArticleId,
      });
      vectorHits = bruteForceVectorIndex(records).search(queryEmbedding.vector, {
        limit: params.limit * 3,
        minSimilarity: queryEmbedding.config.minVectorSimilarity,
      });
      vectorAvailable = true;
    } catch (error) {
      // 向量回表失败只关这一路，关键词仍要给出结果
      console.error('[RAG] 向量通道不可用:', error);
      degraded = 'vector_unavailable';
    }
  } else {
    degraded = queryEmbedding.status === 'disabled' ? 'vector_disabled' : 'vector_unavailable';
  }

  const fused = fuse({
    vectorHits,
    bm25Hits: keywordHits,
    vectorAvailable,
    bm25Available: true,
    vectorWeight: retrievalConfig.vectorWeight,
    keywordWeight: retrievalConfig.keywordWeight,
  });

  const selected = mmrSelect({
    candidates: fused,
    limit: params.limit,
    relevanceWeight: retrievalConfig.mmrRelevanceWeight,
    diversityWeight: retrievalConfig.mmrDiversityWeight,
    maxPerSection: MMR_MAX_PER_SECTION,
  });
  const hits = selected.map((chunk) => ({ chunk, snippet: buildSnippet(chunk, queryTokens) }));

  const formatted = formatSearchResult({ hits, candidateCount: fused.length, degraded });
  return options?.includeHits === true ? { ...formatted, hits } : formatted;
}
