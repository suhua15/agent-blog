'use client';
// 折叠块的两个入口：工具栏命令，以及输入 `::details ` 后按空格触发的 input rule
import { $command, $inputRule } from '@milkdown/kit/utils';
import { InputRule } from '@milkdown/kit/prose/inputrules';
import { TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state';
import type { NodeType } from '@milkdown/kit/prose/model';
import { detailsSchema } from './detailsSchema';
import { insertDetailsBlock } from './insertDetailsBlock';

/** 把光标所在的整个文本块换成折叠块，并把光标放进标题行（input rule 用：段内只有标记文本） */
function replaceBlockWithDetails(state: EditorState, detailsType: NodeType): Transaction | null {
  const { $from } = state.selection;
  if ($from.depth < 1) return null;
  const node = detailsType.createAndFill({ open: true });
  if (!node) return null;
  const start = $from.before($from.depth);
  const end = $from.after($from.depth);
  const tr = state.tr.replaceWith(start, end, node);
  tr.setSelection(TextSelection.near(tr.doc.resolve(start + 2)));
  return tr;
}

export const detailsInputRule = $inputRule((ctx) =>
  new InputRule(/^:{2,3}\s?details[ \t]$/, (state) => replaceBlockWithDetails(state, detailsSchema.type(ctx))),
);

export const insertDetailsCommand = $command('InsertDetails', (ctx) => () => (state, dispatch) => {
  const tr = insertDetailsBlock(state, detailsSchema.type(ctx));
  if (!tr) return false;
  dispatch?.(tr.scrollIntoView());
  return true;
});
