// 折叠块节点：details 容器 + summary 标题（可编辑）+ content 正文，标题与正文各占一个子节点
import { $node } from '@milkdown/kit/utils';

/** 标题行是 inline* textblock，回车跳正文由 detailsKeymap 接管 */
export const detailsSummarySchema = $node('detailsSummary', () => ({
  content: 'inline*',
  defining: true,
  parseDOM: [{ tag: 'div[data-details-summary]' }],
  toDOM: () => ['div', { class: 'milkdown-details-summary', 'data-details-summary': 'true' }, 0],
  parseMarkdown: {
    match: (node) => node.type === 'detailsSummary',
    runner: (state, node, type) => {
      state.openNode(type).next(node.children).closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'detailsSummary',
    runner: (state, node) => {
      state.openNode('detailsSummary').next(node.content).closeNode();
    },
  },
}));

/** 正文块容器；序列化时它内部的内容直接成为围栏中间的部分 */
export const detailsContentSchema = $node('detailsContent', () => ({
  content: 'block+',
  defining: true,
  parseDOM: [{ tag: 'div[data-details-content]' }],
  toDOM: () => ['div', { class: 'milkdown-details-content', 'data-details-content': 'true' }, 0],
  parseMarkdown: {
    match: (node) => node.type === 'detailsContent',
    runner: (state, node, type) => {
      state.openNode(type).next(node.children).closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'detailsContent',
    runner: (state, node) => {
      state.openNode('detailsContent').next(node.content).closeNode();
    },
  },
}));

/** 折叠块本体：isolating 防止 Backspace 把标题与正文合并到相邻块 */
export const detailsSchema = $node('details', () => ({
  content: 'detailsSummary detailsContent',
  group: 'block',
  defining: true,
  isolating: true,
  // open 存成节点属性：不写进 Markdown，解析时默认收起；编辑器新建时显式传 true 展开
  attrs: { open: { default: false, validate: 'boolean' } },
  parseDOM: [
    {
      tag: 'div[data-details]',
      getAttrs: (dom) => ({ open: !(dom instanceof HTMLElement) || dom.dataset.open !== 'false' }),
    },
  ],
  toDOM: (node) => [
    'div',
    { class: 'milkdown-details', 'data-details': 'true', 'data-open': String(node.attrs.open) },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === 'details',
    runner: (state, node, type) => {
      state.openNode(type).next(node.children).closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'details',
    runner: (state, node) => {
      state.openNode('details').next(node.content).closeNode();
    },
  },
}));
