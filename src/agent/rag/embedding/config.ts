import type { PrismaClient } from '@/generated/prisma/client';
import { openModelKey } from '@/agent/models/apiKey';
import {
  DEFAULT_EMBEDDING_BASE_URL,
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_EMBEDDING_PROVIDER,
  isEmbeddingDimensionAllowed,
  isEmbeddingModel,
  isEmbeddingProvider,
  type EmbeddingModel,
  type EmbeddingProviderName,
} from '@/agent/rag/embedding/modelCatalog';
import { FUSION_KEYWORD_WEIGHT, FUSION_VECTOR_WEIGHT } from '@/agent/rag/retrieval/fusion';
import { MMR_DIVERSITY_WEIGHT, MMR_RELEVANCE_WEIGHT } from '@/agent/rag/retrieval/mmr';

export const RAG_EMBEDDING_SETTING_KEY = 'ask_rag_embedding';

/** 原始余弦下限；低于它的向量命中不进入归一化。 */
export const DEFAULT_MIN_VECTOR_SIMILARITY = 0.5;

export interface RagEmbeddingConfig {
  enabled: boolean;
  provider: EmbeddingProviderName;
  baseUrl: string;
  model: EmbeddingModel;
  dimensions: number;
  /** 原始余弦下限；0~1，先过滤再做 min-max。 */
  minVectorSimilarity: number;
  /** 融合时向量通道权重；仅两路都有结果时生效。 */
  vectorWeight: number;
  /** 融合时关键词通道权重；仅两路都有结果时生效。 */
  keywordWeight: number;
  /** MMR 的相关度权重。 */
  mmrRelevanceWeight: number;
  /** MMR 的多样性权重。 */
  mmrDiversityWeight: number;
  apiKeyEnc: string | null;
  updatedAt: number;
}

export type RagEmbeddingConfigErrorCode =
  | 'invalid_config'
  | 'invalid_provider'
  | 'invalid_model'
  | 'invalid_dimensions'
  | 'invalid_min_vector_similarity'
  | 'invalid_weights'
  | 'invalid_base_url';

export class RagEmbeddingConfigError extends Error {
  constructor(
    readonly code: RagEmbeddingConfigErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RagEmbeddingConfigError';
  }
}

type SettingStore = Pick<PrismaClient, 'setting'>;

export const DEFAULT_RAG_EMBEDDING_CONFIG: RagEmbeddingConfig = {
  enabled: false,
  provider: DEFAULT_EMBEDDING_PROVIDER,
  baseUrl: DEFAULT_EMBEDDING_BASE_URL,
  model: DEFAULT_EMBEDDING_MODEL,
  dimensions: DEFAULT_EMBEDDING_DIMENSIONS,
  minVectorSimilarity: DEFAULT_MIN_VECTOR_SIMILARITY,
  vectorWeight: FUSION_VECTOR_WEIGHT,
  keywordWeight: FUSION_KEYWORD_WEIGHT,
  mmrRelevanceWeight: MMR_RELEVANCE_WEIGHT,
  mmrDiversityWeight: MMR_DIVERSITY_WEIGHT,
  apiKeyEnc: null,
  updatedAt: 0,
};

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validateBaseUrl(value: unknown): string {
  if (value === undefined || value === null || value === '') return DEFAULT_EMBEDDING_BASE_URL;
  if (typeof value !== 'string') {
    throw new RagEmbeddingConfigError('invalid_base_url', 'baseUrl 必须是字符串');
  }

  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new RagEmbeddingConfigError('invalid_base_url', 'baseUrl 不是合法 URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new RagEmbeddingConfigError('invalid_base_url', 'baseUrl 只允许 https');
  }
  return parsed.toString();
}

/** 校验 0~1 权重；旧配置缺字段时回填默认值。 */
function readWeight(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new RagEmbeddingConfigError('invalid_weights', `${field} 必须在 0~1 之间`);
  }
  return value;
}

/** 校验并归一化配置；缺省值只用于读取旧配置，不替用户伪造 Key。 */
export function validateRagEmbeddingConfig(value: unknown): RagEmbeddingConfig {
  const record = readRecord(value);
  if (record === null) {
    throw new RagEmbeddingConfigError('invalid_config', 'embedding 配置必须是对象');
  }

  const enabled = record.enabled ?? false;
  if (typeof enabled !== 'boolean') {
    throw new RagEmbeddingConfigError('invalid_config', 'enabled 必须是布尔值');
  }

  const provider = record.provider ?? DEFAULT_EMBEDDING_PROVIDER;
  if (typeof provider !== 'string' || !isEmbeddingProvider(provider)) {
    throw new RagEmbeddingConfigError('invalid_provider', 'provider 只支持 dashscope');
  }

  const model = record.model ?? DEFAULT_EMBEDDING_MODEL;
  if (typeof model !== 'string' || !isEmbeddingModel(model)) {
    throw new RagEmbeddingConfigError('invalid_model', '未知的 embedding 模型');
  }

  const dimensions = record.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS;
  if (
    typeof dimensions !== 'number' ||
    !Number.isInteger(dimensions) ||
    !isEmbeddingDimensionAllowed(model, dimensions)
  ) {
    throw new RagEmbeddingConfigError('invalid_dimensions', '该模型不支持这个维度');
  }

  const minVectorSimilarity = record.minVectorSimilarity ?? DEFAULT_MIN_VECTOR_SIMILARITY;
  if (
    typeof minVectorSimilarity !== 'number' ||
    !Number.isFinite(minVectorSimilarity) ||
    minVectorSimilarity < 0 ||
    minVectorSimilarity > 1
  ) {
    throw new RagEmbeddingConfigError('invalid_min_vector_similarity', 'minVectorSimilarity 必须在 0~1 之间');
  }

  const vectorWeight = readWeight(record.vectorWeight, FUSION_VECTOR_WEIGHT, 'vectorWeight');
  const keywordWeight = readWeight(record.keywordWeight, FUSION_KEYWORD_WEIGHT, 'keywordWeight');
  const mmrRelevanceWeight = readWeight(record.mmrRelevanceWeight, MMR_RELEVANCE_WEIGHT, 'mmrRelevanceWeight');
  const mmrDiversityWeight = readWeight(record.mmrDiversityWeight, MMR_DIVERSITY_WEIGHT, 'mmrDiversityWeight');

  if (vectorWeight + keywordWeight <= 0) {
    throw new RagEmbeddingConfigError('invalid_weights', 'vectorWeight 与 keywordWeight 不能同时为 0');
  }
  if (mmrRelevanceWeight + mmrDiversityWeight <= 0) {
    throw new RagEmbeddingConfigError('invalid_weights', 'MMR 权重不能同时为 0');
  }

  const apiKeyEnc = record.apiKeyEnc ?? null;
  if (apiKeyEnc !== null && typeof apiKeyEnc !== 'string') {
    throw new RagEmbeddingConfigError('invalid_config', 'apiKeyEnc 必须是字符串或 null');
  }

  const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : 0;

  return {
    enabled,
    provider,
    baseUrl: validateBaseUrl(record.baseUrl),
    model,
    dimensions,
    minVectorSimilarity,
    vectorWeight,
    keywordWeight,
    mmrRelevanceWeight,
    mmrDiversityWeight,
    apiKeyEnc,
    updatedAt,
  };
}

/** 读取配置；没有配置时返回安全的默认值（enabled=false、无 Key）。 */
export async function loadRagEmbeddingConfig(store: SettingStore): Promise<RagEmbeddingConfig> {
  const row = await store.setting.findUnique({ where: { key: RAG_EMBEDDING_SETTING_KEY } });
  if (row === null) return { ...DEFAULT_RAG_EMBEDDING_CONFIG };

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    throw new RagEmbeddingConfigError('invalid_config', 'embedding 配置不是合法 JSON');
  }
  return validateRagEmbeddingConfig(parsed);
}

/** 解密 Key；调用方负责错误分类，不把明文写日志。 */
export function resolveRagEmbeddingApiKey(config: RagEmbeddingConfig): string | null {
  if (config.apiKeyEnc === null || config.apiKeyEnc.trim() === '') return null;
  const apiKey = openModelKey(config.apiKeyEnc).trim();
  return apiKey || null;
}
