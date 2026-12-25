import type { RagStore } from '@/agent/rag/shared/store';
import { buildEmbeddingInput, EMBEDDING_INPUT_TEMPLATE } from '@/agent/rag/embedding/input';
import { splitEmbeddingBatches, type EmbeddingRuntime } from '@/agent/rag/embedding/embedder';
import { EmbeddingRequestError } from '@/agent/rag/embedding/dashscopeClient';
import { computeEmbeddingHash, computeEmbeddingSignature } from '@/agent/rag/embedding/signature';

export interface EmbeddableChunk {
  id: string;
  articleTitle: string;
  headingPath: string;
  text: string;
}

export interface EmbedChunksSummary {
  cachedChunks: number;
  embeddedChunks: number;
  failedChunks: number;
}

export interface EmbedProgress {
  processedChunks: number;
  totalChunks: number;
  embeddedChunks: number;
  failedChunks: number;
}

// 每次查询缓存的哈希数量
const HASH_QUERY_BATCH_SIZE = 500;

function encodeVector(vector: readonly number[]): Buffer {
  const buffer = Buffer.alloc(vector.length * 4);
  for (let index = 0; index < vector.length; index += 1) {
    buffer.writeFloatLE(vector[index], index * 4);
  }
  return buffer;
}

/** 把块文本写入向量缓存并回填链接；先查缓存，未命中的才调 API。 */
export async function embedChunks(
  chunks: readonly EmbeddableChunk[],
  deps: {
    store: RagStore;
    runtime: EmbeddingRuntime;
    onProgress?: (progress: EmbedProgress) => void;
  },
): Promise<EmbedChunksSummary> {
  if (chunks.length === 0) {
    return { cachedChunks: 0, embeddedChunks: 0, failedChunks: 0 };
  }

  // 将向量文本格式化规则、模型、维度、输入类型固定，压成签名
  const signature = computeEmbeddingSignature({
    template: EMBEDDING_INPUT_TEMPLATE,
    model: deps.runtime.provider.model,
    dimensions: deps.runtime.provider.dimensions,
    kind: 'document',
  });

  const rows = chunks.map((chunk) => {
    const text = buildEmbeddingInput({
      title: chunk.articleTitle,
      headingPath: chunk.headingPath,
      text: chunk.text,
    });
    return {
      chunk,
      text,
      hash: computeEmbeddingHash({ signature, text }),
    };
  });

  // 创建hash 和 text 双向映射，方便后续查询
  const hashToText = new Map<string, string>();
  const textToHash = new Map<string, string>();
  for (const row of rows) {
    hashToText.set(row.hash, row.text);
    textToHash.set(row.text, row.hash);
  }

  const cachedHashes = new Set<string>();
  const hashes = [...hashToText.keys()];
  for (let offset = 0; offset < hashes.length; offset += HASH_QUERY_BATCH_SIZE) {
    const batch = hashes.slice(offset, offset + HASH_QUERY_BATCH_SIZE);
    const existing = await deps.store.textEmbedding.findMany({
      where: { hash: { in: batch } },
      select: { hash: true },
    });
    // 记录已存在的哈希
    for (const row of existing) cachedHashes.add(row.hash);
  }

  const missing = [...hashToText.entries()].filter(([hash]) => !cachedHashes.has(hash));
  const embeddedHashes = new Set<string>();
  let processedChunks = chunks.length - missing.length;
  let embeddedChunks = 0;
  let failedChunks = 0;
  const reportProgress = () => {
    deps.onProgress?.({
      processedChunks,
      totalChunks: chunks.length,
      embeddedChunks,
      failedChunks,
    });
  };
  reportProgress();

  for (const batchTexts of splitEmbeddingBatches(missing.map(([, text]) => text))) {
    const batchHashes = batchTexts.map((text) => {
      const hash = textToHash.get(text);
      if (hash === undefined) throw new Error('embedding 文本与哈希映射丢失');
      return hash;
    });

    let shouldStop = false;
    try {
      // 调用 provider 向量化
      const vectors = await deps.runtime.provider.embed(batchTexts, 'document');
      if (vectors.length !== batchTexts.length) {
        throw new Error('embedding 返回条数不符');
      }

      for (let index = 0; index < batchHashes.length; index += 1) {
        const vector = vectors[index];
        if (vector.length !== deps.runtime.provider.dimensions) {
          throw new Error('embedding 维度不符');
        }
        const hash = batchHashes[index];
        // 写入向量缓存
        await deps.store.textEmbedding.upsert({
          where: { hash },
          create: {
            hash,
            model: deps.runtime.provider.model,
            dimensions: deps.runtime.provider.dimensions,
            vector: encodeVector(vector),
          },
          update: {},
        });
        embeddedHashes.add(hash);
      }
      embeddedChunks += batchHashes.length;
    } catch (error) {
      failedChunks += batchHashes.length;
      console.error('[RAG] embedding 批次失败:', error instanceof EmbeddingRequestError ? error.code : 'unknown');
      shouldStop = error instanceof EmbeddingRequestError && error.code === 'key_invalid';
    }
    processedChunks += batchTexts.length;
    reportProgress();
    if (shouldStop) break;
  }

  const availableHashes = new Set([...cachedHashes, ...embeddedHashes]);

  // 回填向量哈希到文章块
  for (const row of rows) {
    if (!availableHashes.has(row.hash)) continue;
    await deps.store.articleChunk.updateMany({
      where: { id: row.chunk.id, embeddingHash: null },
      data: { embeddingHash: row.hash },
    });
  }

  return {
    cachedChunks: rows.filter((row) => cachedHashes.has(row.hash)).length,
    embeddedChunks: rows.filter((row) => embeddedHashes.has(row.hash)).length,
    failedChunks: rows.filter((row) => !availableHashes.has(row.hash)).length,
  };
}
