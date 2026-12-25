// 折叠块序列化：把 mdast 的 details 节点写回 `::details 标题 … ::` 围栏
import type { MarkdownNode } from '@milkdown/kit/transformer';

export interface DetailsStringifyState {
  containerFlow: (parent: { children?: MarkdownNode[] }, info: unknown) => string;
  containerPhrasing: (parent: { children?: MarkdownNode[] }, info: unknown) => string;
}

/** 标题取 detailsSummary 的行内文本，正文取 detailsContent 的块内容 */
export function detailsStringifyHandler(
  node: MarkdownNode,
  _parent: unknown,
  state: DetailsStringifyState,
  info: unknown,
): string {
  const [summary, content] = node.children ?? [];
  const title = summary ? state.containerPhrasing(summary, info).trim() : '';
  const body = content ? state.containerFlow(content, info).trim() : '';
  const opener = title ? `::details ${title}` : '::details';
  return body ? `${opener}\n\n${body}\n\n::` : `${opener}\n\n::`;
}
