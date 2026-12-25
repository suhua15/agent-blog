import type { PrismaClient } from '@/generated/prisma/client';
import { maskModelKey, openModelKey, sealModelKey } from '@/agent/models/apiKey';
import {
  loadRagEmbeddingConfig,
  RAG_EMBEDDING_SETTING_KEY,
  RagEmbeddingConfigError,
  validateRagEmbeddingConfig,
  type RagEmbeddingConfig,
} from '@/agent/rag/embedding/config';

export interface RagEmbeddingAdminView {
  enabled: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  dimensions: number;
  minVectorSimilarity: number;
  vectorWeight: number;
  keywordWeight: number;
  mmrRelevanceWeight: number;
  mmrDiversityWeight: number;
  apiKeyConfigured: boolean;
  apiKeyMasked: string | null;
  updatedAt: number;
}

export interface RagEmbeddingInput {
  enabled?: boolean;
  provider?: string;
  baseUrl?: string;
  model?: string;
  dimensions?: number;
  minVectorSimilarity?: number;
  vectorWeight?: number;
  keywordWeight?: number;
  mmrRelevanceWeight?: number;
  mmrDiversityWeight?: number;
  /** 只在填了新 Key 时替换；空串表示保留旧 Key。 */
  apiKey?: string;
}

type SettingStore = Pick<PrismaClient, 'setting'>;

function hasStoredKey(config: RagEmbeddingConfig): boolean {
  return config.apiKeyEnc !== null && config.apiKeyEnc.trim() !== '';
}

function maskStoredKey(config: RagEmbeddingConfig): string | null {
  const apiKeyEnc = config.apiKeyEnc;
  if (apiKeyEnc === null || apiKeyEnc.trim() === '') return null;
  try {
    return maskModelKey(openModelKey(apiKeyEnc));
  } catch {
    return null;
  }
}

/** 后台视图：不返回明文 Key，解不开的密文只标为已配置但无掩码。 */
export function toRagEmbeddingAdminView(config: RagEmbeddingConfig): RagEmbeddingAdminView {
  return {
    enabled: config.enabled,
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    dimensions: config.dimensions,
    minVectorSimilarity: config.minVectorSimilarity,
    vectorWeight: config.vectorWeight,
    keywordWeight: config.keywordWeight,
    mmrRelevanceWeight: config.mmrRelevanceWeight,
    mmrDiversityWeight: config.mmrDiversityWeight,
    apiKeyConfigured: hasStoredKey(config),
    apiKeyMasked: maskStoredKey(config),
    updatedAt: config.updatedAt,
  };
}

export interface SaveRagEmbeddingResult {
  config: RagEmbeddingConfig;
  /** 模型或维度变化后旧向量空间失效，必须全量重建 */
  requiresFullReindex: boolean;
}

/** 只有模型或维度变化才需要全量重建；Key、阈值、开关都不改变向量空间。 */
export function embeddingIdentityChanged(
  previous: RagEmbeddingConfig,
  next: RagEmbeddingConfig,
): boolean {
  return previous.model !== next.model || previous.dimensions !== next.dimensions;
}

/** 保存整份配置；新 Key 走密文，空 Key 保留旧值。 */
export async function saveRagEmbeddingConfig(
  store: SettingStore,
  input: RagEmbeddingInput,
): Promise<SaveRagEmbeddingResult> {
  const current = await loadRagEmbeddingConfig(store);
  const plaintextKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const apiKeyEnc = plaintextKey === '' ? current.apiKeyEnc : sealModelKey(plaintextKey);

  const config = validateRagEmbeddingConfig({
    enabled: input.enabled ?? current.enabled,
    provider: input.provider ?? current.provider,
    baseUrl: input.baseUrl ?? current.baseUrl,
    model: input.model ?? current.model,
    dimensions: input.dimensions ?? current.dimensions,
    minVectorSimilarity: input.minVectorSimilarity ?? current.minVectorSimilarity,
    vectorWeight: input.vectorWeight ?? current.vectorWeight,
    keywordWeight: input.keywordWeight ?? current.keywordWeight,
    mmrRelevanceWeight: input.mmrRelevanceWeight ?? current.mmrRelevanceWeight,
    mmrDiversityWeight: input.mmrDiversityWeight ?? current.mmrDiversityWeight,
    apiKeyEnc,
    updatedAt: Date.now(),
  });

  if (config.enabled && !hasStoredKey(config)) {
    throw new RagEmbeddingConfigError('invalid_config', '启用前请先填写 Key');
  }

  await store.setting.upsert({
    where: { key: RAG_EMBEDDING_SETTING_KEY },
    update: { value: JSON.stringify(config) },
    create: { key: RAG_EMBEDDING_SETTING_KEY, value: JSON.stringify(config) },
  });
  return {
    config,
    requiresFullReindex: embeddingIdentityChanged(current, config),
  };
}
