// 折叠块键盘判定：标题行 Enter/↓ 进正文；正文最后一行按 ↓ 跳出折叠块（后面没块就补一段）
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { ResolvedPos } from '@milkdown/kit/prose/model';

/** 从当前光标往上找最近的 details 祖先，返回深度；没有返回 -1 */
function findDetailsDepth($from: ResolvedPos): number {
  for (let depth = $from.depth - 1; depth >= 0; depth -= 1) {
    if ($from.node(depth).type.name === 'details') return depth;
  }
  return -1;
}

export function handleDetailsKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  if (event.isComposing) return false;
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key !== 'Enter' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;

  const { state } = view;
  const { $from, empty } = state.selection;
  if (!empty) return false;

  const detailsDepth = findDetailsDepth($from);
  if (detailsDepth < 0) return false;
  // 正文起点 = details 内容起点 + 标题节点尺寸
  const contentStart = $from.start(detailsDepth) + $from.node(detailsDepth).child(0).nodeSize;

  const detailsNode = $from.node(detailsDepth);
  const expand = (tr: typeof state.tr) =>
    detailsNode.attrs.open ? tr : tr.setNodeMarkup($from.before(detailsDepth), undefined, { open: true });

  if (event.key === 'Enter') {
    if ($from.parent.type.name !== 'detailsSummary') return false;
    const first = detailsNode.child(1).firstChild;
    const tr = expand(state.tr);
    if (!first || first.content.size > 0) {
      tr.insert(contentStart + 1, state.schema.nodes.paragraph.create());
    }
    tr.setSelection(TextSelection.create(tr.doc, contentStart + 2));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // 标题行按 ↑：折叠块是文档第一个块时在它上面补一段，上面有内容则交默认行为
  if (event.key === 'ArrowUp') {
    if ($from.parent.type.name !== 'detailsSummary') return false;
    if ($from.before(detailsDepth) !== 0) return false;
    const tr = state.tr.insert(0, state.schema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, 1));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // 标题行按 ↓：进正文第一块；收起时先展开，否则光标会落进 display:none 的内容里
  if ($from.parent.type.name === 'detailsSummary') {
    const tr = expand(state.tr);
    tr.setSelection(TextSelection.near(tr.doc.resolve(contentStart + 2), 1));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // 正文按 ↓：只在自己最后一行末尾接管，块内换行交给默认行为
  if (!$from.parent.isTextblock || $from.parentOffset !== $from.parent.content.size) return false;
  const contentDepth = detailsDepth + 1;
  const contentNode = $from.node(contentDepth);
  if (contentNode.type.name !== 'detailsContent') return false;
  if ($from.index(contentDepth) !== contentNode.childCount - 1) return false;
  const detailsEnd = $from.after(detailsDepth);
  // 后面已有块时默认行为会移到下一个块，不插新段
  if (detailsEnd < state.doc.content.size) return false;

  const tr = state.tr.insert(detailsEnd, state.schema.nodes.paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, detailsEnd + 1));
  view.dispatch(tr.scrollIntoView());
  return true;
}
