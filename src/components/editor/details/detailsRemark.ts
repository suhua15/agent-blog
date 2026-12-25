// 折叠块解析装配：把 mdast 转换做成 unified 插件，由 configureSharedDetails 注册
import type { MarkdownNode, Root } from '@milkdown/kit/transformer';
import { convertMarkdownTree } from './detailsMarkdownTree';

/** 注册时机必须早于 SchemaReady：schema 会在这里才把 remarkPluginsCtx 合并进 remark 处理器 */
export function detailsRemarkPlugin() {
  return (tree: Root) => {
    const root = tree as MarkdownNode;
    root.children = convertMarkdownTree(root).children;
  };
}
