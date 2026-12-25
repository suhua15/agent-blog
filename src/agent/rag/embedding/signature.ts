import { createHash } from 'node:crypto';
import type { EmbeddingInputKind } from '@/agent/rag/embedding/input';

/** 计算向量签名；模板、模型、维度、输入类型任一变化，旧向量都不能复用。 */
export function computeEmbeddingSignature(input: {
  template: unknown;
  model: string;
  dimensions: number;
  kind: EmbeddingInputKind;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        template: input.template,
        model: input.model,
        dimensions: input.dimensions,
        kind: input.kind,
      }),
    )
    .digest('hex');
}

/** 计算内容寻址缓存键；输入为向量签名与实际文本。 */
export function computeEmbeddingHash(input: { signature: string; text: string }): string {
  return createHash('sha256').update(`${input.signature}|${input.text}`).digest('hex');
}
