/** embedding provider 名称；当前只实现 DashScope，未知值不允许保存。 */
export type EmbeddingProviderName = 'dashscope';

/** 已知的 embedding 模型；未知模型不允许保存。 */
export type EmbeddingModel = 'text-embedding-v4' | 'text-embedding-v3';

export const DEFAULT_EMBEDDING_PROVIDER: EmbeddingProviderName = 'dashscope';
export const DEFAULT_EMBEDDING_MODEL: EmbeddingModel = 'text-embedding-v4';
export const DEFAULT_EMBEDDING_DIMENSIONS = 1024;
export const DEFAULT_EMBEDDING_BASE_URL =
  'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings';

/** 官方允许的维度集合；配置校验只认这里的值。 */
export const EMBEDDING_MODEL_DIMENSIONS: Readonly<
  Record<EmbeddingModel, readonly number[]>
> = {
  'text-embedding-v4': [2048, 1536, 1024, 768, 512, 256, 128, 64],
  'text-embedding-v3': [1024, 768, 512, 256, 128, 64],
};

/** 是否是当前实现认识的 provider。 */
export function isEmbeddingProvider(value: string): value is EmbeddingProviderName {
  return value === 'dashscope';
}

/** 是否是当前实现认识的模型。 */
export function isEmbeddingModel(value: string): value is EmbeddingModel {
  return Object.hasOwn(EMBEDDING_MODEL_DIMENSIONS, value);
}

/** 该模型是否允许这个维度。 */
export function isEmbeddingDimensionAllowed(
  model: EmbeddingModel,
  dimensions: number,
): boolean {
  return EMBEDDING_MODEL_DIMENSIONS[model].includes(dimensions);
}
