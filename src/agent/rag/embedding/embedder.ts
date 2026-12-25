import type { PrismaClient } from '@/generated/prisma/client';
import {
  loadRagEmbeddingConfig,
  resolveRagEmbeddingApiKey,
  type RagEmbeddingConfig,
} from '@/agent/rag/embedding/config';
import {
  createDashScopeClient,
  EmbeddingRequestError,
  type EmbeddingProvider,
} from '@/agent/rag/embedding/dashscopeClient';
import {
  clearEmbeddingProviderHealth,
  getEmbeddingProviderBlockReason,
  recordEmbeddingProviderFailure,
} from '@/agent/rag/embedding/providerHealth';

export const EMBEDDING_BATCH_MAX_ITEMS = 10;
export const EMBEDDING_BATCH_MAX_TOKENS = 28_000;
export const EMBEDDING_TEXT_MAX_TOKENS = 8_192;

/** 查询向量超时；检索在用户面前，失败直接退关键词。 */
const QUERY_EMBEDDING_TIMEOUT_MS = 3_000;

export interface EmbeddingRuntime {
  config: RagEmbeddingConfig;
  provider: EmbeddingProvider;
}

export interface EmbeddingIdentity {
  model: string | null;
  dimensions: number | null;
}

type SettingStore = Pick<PrismaClient, 'setting'>;

/** 读取索引指纹使用的模型与维度；未启用或配置不可用时返回 null。 */
export async function loadEmbeddingIdentity(store: SettingStore): Promise<EmbeddingIdentity> {
  try {
    const config = await loadRagEmbeddingConfig(store);
    if (!config.enabled) return { model: null, dimensions: null };
    return { model: config.model, dimensions: config.dimensions };
  } catch {
    return { model: null, dimensions: null };
  }
}

/** 读取配置并创建索引客户端；未启用、无 Key 或解不开时返回 null，让关键词链路继续。 */
export async function loadEmbeddingRuntime(store: SettingStore): Promise<EmbeddingRuntime | null> {
  let config: RagEmbeddingConfig;
  try {
    config = await loadRagEmbeddingConfig(store);
  } catch {
    console.warn('[RAG] embedding 配置不可用，跳过向量化');
    return null;
  }

  if (!config.enabled || config.apiKeyEnc === null) return null;

  let apiKey: string | null;
  try {
    apiKey = resolveRagEmbeddingApiKey(config);
  } catch {
    console.warn('[RAG] embedding Key 解不开，跳过向量化');
    return null;
  }
  if (apiKey === null) return null;

  return {
    config,
    provider: createDashScopeClient({
      baseUrl: config.baseUrl,
      model: config.model,
      dimensions: config.dimensions,
      apiKey,
      timeoutMs: 8_000,
      retry: true,
    }),
  };
}

/** 按字符数估算 token；中文正文按 1 字符 ≈ 1.2 token 留余量。 */
export function estimateEmbeddingTokens(text: string): number {
  return Math.ceil(text.length * 1.2);
}

/** 把文本切成 embedding 批次；同时受 10 条与 28,000 token 限制，单条超 8,192 直接报错。 */
export function splitEmbeddingBatches(texts: readonly string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentTokens = 0;

  for (const text of texts) {
    const tokens = estimateEmbeddingTokens(text);
    if (tokens > EMBEDDING_TEXT_MAX_TOKENS) {
      throw new Error('embedding 单条文本超过 8,192 token 估算');
    }
    if (
      current.length > 0 &&
      (current.length >= EMBEDDING_BATCH_MAX_ITEMS ||
        currentTokens + tokens > EMBEDDING_BATCH_MAX_TOKENS)
    ) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(text);
    currentTokens += tokens;
  }

  if (current.length > 0) batches.push(current);
  return batches;
}

export type QueryEmbeddingResult =
  | { status: 'ok'; vector: Float32Array; config: RagEmbeddingConfig }
  | { status: 'disabled' | 'unavailable'; vector: null; config: RagEmbeddingConfig | null };

/** 生成一次查询向量；未启用、Key 缺失、冷却或调用失败都返回不可用，不抛错。 */
export async function embedQuery(store: SettingStore, query: string): Promise<QueryEmbeddingResult> {
  let config: RagEmbeddingConfig;
  try {
    config = await loadRagEmbeddingConfig(store);
  } catch {
    return { status: 'unavailable', vector: null, config: null };
  }

  if (!config.enabled) return { status: 'disabled', vector: null, config };
  if (getEmbeddingProviderBlockReason() !== null) {
    return { status: 'unavailable', vector: null, config };
  }

  let apiKey: string | null;
  try {
    apiKey = resolveRagEmbeddingApiKey(config);
  } catch {
    return { status: 'unavailable', vector: null, config };
  }
  if (apiKey === null) return { status: 'unavailable', vector: null, config };

  const provider = createDashScopeClient({
    baseUrl: config.baseUrl,
    model: config.model,
    dimensions: config.dimensions,
    apiKey,
    timeoutMs: QUERY_EMBEDDING_TIMEOUT_MS,
    retry: false,
  });

  try {
    const vectors = await provider.embed([query], 'query');
    const vector = vectors[0];
    if (vectors.length !== 1 || vector === undefined || vector.length !== config.dimensions) {
      return { status: 'unavailable', vector: null, config };
    }
    clearEmbeddingProviderHealth();
    return { status: 'ok', vector: Float32Array.from(vector), config };
  } catch (error) {
    if (error instanceof EmbeddingRequestError) {
      recordEmbeddingProviderFailure(error);
      console.warn(`[RAG] 查询向量不可用：${error.code}`);
    } else {
      console.warn('[RAG] 查询向量不可用：unknown');
    }
    return { status: 'unavailable', vector: null, config };
  }
}
