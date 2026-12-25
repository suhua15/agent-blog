import { createHash } from 'node:crypto';
import {
  buildChunks,
  CHUNK_HARD_MAX_CHARS,
  CHUNK_MAX_CHARS,
  CHUNK_MIN_CHARS,
  ATOMIC_BLOCK_MAX_CHARS,
} from '@/agent/rag/chunking/chunkSection';
import { buildEmbeddingInput } from '@/agent/rag/embedding/input';
import { RAG_FTS_SPEC } from '@/agent/rag/indexing/ftsSchema';
import {
  SIGNATURE_SAMPLE_ARTICLE,
  SIGNATURE_SAMPLE_CHUNK,
  SIGNATURE_SAMPLE_TEXTS,
} from '@/agent/rag/indexing/signatureSamples';
import { RAG_QUERY_TOKEN_LIMIT } from '@/agent/rag/shared/limits';
import { DOMAIN_TERMS, STOPWORDS } from '@/agent/rag/tokenize/lexicon';
import { LATIN_MIN_LENGTH, tokenize } from '@/agent/rag/tokenize/tokenize';

/** 归一正文换行；只处理 CRLF/LF，避免只改换行就触发重建。 */
export function normalizeContent(content: string): string {
  return content.replace(/\r\n?/g, '\n');
}

/** 从切块、切词、FTS 配置与行为样本算出索引签名 */
export function computeIndexSignature(): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        chunkingSpec: {
          maxChars: CHUNK_MAX_CHARS,
          atomicMaxChars: ATOMIC_BLOCK_MAX_CHARS,
          minChars: CHUNK_MIN_CHARS,
          hardMaxChars: CHUNK_HARD_MAX_CHARS,
          splitPriority: ['blankLine', 'newline', 'sentencePunctuation', 'hardCut'],
          mergeStrategy: 'preferNext',
        },
        tokenizerSpec: {
          stopwords: Object.keys(STOPWORDS).sort(),
          domainTerms: Object.keys(DOMAIN_TERMS).sort(),
          latinMinLength: LATIN_MIN_LENGTH,
          queryTokenCap: RAG_QUERY_TOKEN_LIMIT,
        },
        ftsSpec: RAG_FTS_SPEC,
        chunkingSampleOutput: buildChunks('样本文章', SIGNATURE_SAMPLE_ARTICLE),
        tokenizerSampleOutput: SIGNATURE_SAMPLE_TEXTS.map((text) => tokenize(text)),
        embeddingInputSampleOutput: buildEmbeddingInput(SIGNATURE_SAMPLE_CHUNK),
      }),
    )
    .digest('hex');
}

/** 文章块检索数据构建指纹：签名 + 模型/维度 + 标题 + 正文 */
export function computeRagIndexBuildHash(input: {
  signature: string;
  model: string | null;
  dimensions: number | null;
  title: string;
  content: string;
}): string {
  const dimensions = input.dimensions === null ? '' : String(input.dimensions);
  return createHash('sha256')
    .update(`${input.signature}|${input.model ?? ''}|${dimensions}|${input.title}\n${normalizeContent(input.content)}`)
    .digest('hex');
}
