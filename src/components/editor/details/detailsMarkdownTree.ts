// 折叠块解析（纯函数）：把 `::details 标题` 与收尾 `::` 之间的同级块收进 details 节点
import type { MarkdownNode } from '@milkdown/kit/transformer';

/** 识别 `::details`（兼容旧的 `:::details`）开头，冒号后必须是空格或行尾，避免吞掉 `::detailsx` */
const OPENER_TEST = /^:{2,3}\s?details(?:[ \t]|$)/;
/** 去掉前缀时顺带吃掉紧跟的一个空格 */
const OPENER_PREFIX = /^:{2,3}\s?details[ \t]?/;
/** 收尾行：`::` 或旧写法 `:::` 独占一段 */
const CLOSER_TEST = /^:{2,3}$/;
/** 只有这些容器的子节点继续往下找折叠块，段落、标题内部不参与 */
const BLOCK_CONTAINERS: Record<string, true> = {
  root: true,
  blockquote: true,
  list: true,
  listItem: true,
  footnoteDefinition: true,
};

function isOpener(node: MarkdownNode): boolean {
  if (node.type !== 'paragraph') return false;
  const first = node.children?.[0];
  return typeof first?.value === 'string' && OPENER_TEST.test(first.value);
}

function isCloser(node: MarkdownNode): boolean {
  if (node.type !== 'paragraph') return false;
  const text = (node.children ?? []).map((child) => (typeof child.value === 'string' ? child.value : '')).join('');
  return CLOSER_TEST.test(text.trim());
}

/** 取走标题部分：前缀从第一个 text 子节点上剥掉，剥空就丢掉该节点 */
function takeTitle(node: MarkdownNode): MarkdownNode[] {
  const children = [...(node.children ?? [])];
  const first = children[0];
  if (typeof first?.value === 'string') {
    const stripped = first.value.replace(OPENER_PREFIX, '');
    if (stripped === '') children.shift();
    else children[0] = { ...first, value: stripped };
  }
  return children;
}

/** 从 opener 之后找配对的收尾行，期间嵌套的 opener 计入深度 */
function findCloser(children: MarkdownNode[], openerIndex: number): number {
  let depth = 1;
  for (let index = openerIndex + 1; index < children.length; index += 1) {
    const node = children[index];
    if (isOpener(node)) {
      depth += 1;
      continue;
    }
    if (isCloser(node)) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function convertChildren(children: MarkdownNode[]): MarkdownNode[] {
  const output: MarkdownNode[] = [];
  let index = 0;

  while (index < children.length) {
    const node = children[index];
    if (isOpener(node)) {
      const closerIndex = findCloser(children, index);
      if (closerIndex !== -1) {
        const body = convertChildren(children.slice(index + 1, closerIndex));
        output.push({
          type: 'details',
          children: [
            { type: 'detailsSummary', children: takeTitle(node) },
            // detailsContent 在 ProseMirror 里是 block+，空正文要补一个空段落
            { type: 'detailsContent', children: body.length > 0 ? body : [{ type: 'paragraph', children: [] }] },
          ],
        });
        index = closerIndex + 1;
        continue;
      }
    }
    if (node.children && BLOCK_CONTAINERS[node.type]) {
      output.push({ ...node, children: convertChildren(node.children) });
    } else {
      output.push(node);
    }
    index += 1;
  }

  return output;
}

/** 没有收尾行的 opener 原样保留为段落，不把后续内容静默吞进折叠块 */
export function convertMarkdownTree(root: MarkdownNode): MarkdownNode {
  if (!root.children) return root;
  return { ...root, children: convertChildren(root.children) };
}
