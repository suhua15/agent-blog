/** embedding 输入类型；query 暂不缓存，kind 用于区分非对称向量。 */
export type EmbeddingInputKind = 'document' | 'query';

/** 拼 embedding 输入文本的格式规则；改分隔符会改变 embedding 签名与缓存键。 */
export const EMBEDDING_INPUT_TEMPLATE = {
  titlePrefix: '《',
  titleSuffix: '》',
  separator: '\n',
} as const;

/** 按固定格式拼接文档块文本：标题、标题路径、正文。 */
export function buildEmbeddingInput(input: { title: string; headingPath: string; text: string }): string {
  return (
    `${EMBEDDING_INPUT_TEMPLATE.titlePrefix}${input.title}` +
    `${EMBEDDING_INPUT_TEMPLATE.titleSuffix}` +
    `${EMBEDDING_INPUT_TEMPLATE.separator}${input.headingPath}` +
    `${EMBEDDING_INPUT_TEMPLATE.separator}${input.text}`
  );
}
