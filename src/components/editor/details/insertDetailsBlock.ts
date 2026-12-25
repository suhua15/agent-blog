// 工具栏插入折叠块：最外层的空段落就地变成折叠块，其余情况插在当前顶层块之后
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorState, Transaction } from '@milkdown/kit/prose/state';
import type { NodeType } from '@milkdown/kit/prose/model';

/** 工具栏插入：最外层的空段落就地变成折叠块，其余情况插在当前顶层块之后，不破坏已有内容 */
export function insertDetailsBlock(state: EditorState, detailsType: NodeType): Transaction | null {
  const { $from } = state.selection;
  if ($from.depth < 1) return null;
  const node = detailsType.createAndFill({ open: true });
  if (!node) return null;

  if ($from.depth === 1 && $from.parent.isTextblock && $from.parent.content.size === 0) {
    const start = $from.before(1);
    const tr = state.tr.replaceWith(start, $from.after(1), node);
    tr.setSelection(TextSelection.near(tr.doc.resolve(start + 2)));
    return tr;
  }

  const insertPosition = $from.after(1);
  const tr = state.tr.insert(insertPosition, node);
  tr.setSelection(TextSelection.near(tr.doc.resolve(insertPosition + 2)));
  return tr;
}

