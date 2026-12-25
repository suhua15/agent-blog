'use client';
// 通用「从 block 边界方向键退出」工具：
// 当光标已到达某个 block 的"开头"或"末尾"时，把光标挪出该 block：
//   - prev 方向（ArrowUp / ArrowLeft）：移到 block 前面；如果 block 是 doc 第一个，插 paragraph 承接
//   - next 方向（ArrowDown / ArrowRight）：移到 block 后面；如果 block 是 doc 最后一个，插 paragraph 承接
// 调用方自己负责：① 定位 anchorNodeDepth；② 判断"光标是否真的在 block 开头/末尾"
//
// code_block 用法：anchorNodeDepth = $from.depth（$from.parent 就是 code_block）
//   开头条件: $from.parentOffset === 0
//   末尾条件: $from.parentOffset === $from.parent.content.size
//
// blockquote 用法：anchorNodeDepth = bqDepth（blockquote 是祖先）
//   开头条件: $from.parentOffset === 0 && $from.index(bqDepth) === 0（第一个子块的第一个字符）
//   末尾条件: $from.parentOffset === $from.parent.content.size && $from.indexAfter(bqDepth) === bqNode.childCount
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { ResolvedPos } from '@milkdown/kit/prose/model';

type SyncActive = () => void;
type Direction = 'prev' | 'next';

/**
 * 通用：把光标从某个 block 内部"撤出"到它的边界外。
 *
 * 当调用方已经确认「光标确实在目标 block 的开头/末尾」时，
 * 本函数负责计算 block 在文档中的位置、构造 transaction、移动光标、派发事件、刷新激活态。
 *
 * ⚠️ 调用方必须先自行确认边界条件再调用——本函数内部不做任何判断，
 *    拿到参数就直接执行撤出。也不调用 e.preventDefault()——
 *    调用方（或上层 wrapper）根据 handleXxxKeyDown 的返回值统一拦截事件。
 *
 * @param view  当前编辑器 EditorView 实例，用来拿 state 和 dispatch transaction。
 * @param $from 当前选区的 ResolvedPos；函数内部用它的 before/after(anchorNodeDepth) 算坐标。
 * @param anchorNodeDepth  **目标 block 在 $from 的祖先链中的深度**（从 0 开始），
 *                        用来定位要退出的那个 block。两种典型情况：
 *                        - 单节点 block（如 code_block）：$from.parent 就是目标 → 传 $from.depth
 *                        - 包裹型 block（如 blockquote）：目标是祖先节点 → 传向上遍历找到的深度
 *                          （例如 $from.depth - 1）
 * @param direction 'prev' = 退出到 block 前面（对应 ArrowUp / ArrowLeft），
 *                  'next' = 退出到 block 后面（对应 ArrowDown / ArrowRight）。
 *                  如果目标 block 正好是 doc 的第一个/最后一个，会自动插一个空 paragraph 承接光标。
 * @param syncActive 退出后刷新工具栏激活态、undo/redo 状态等（通常就是外层的 syncActive 回调）。
 */
export function exitBlockBoundary(
  view: EditorView,
  $from: ResolvedPos,
  anchorNodeDepth: number,
  direction: Direction,
  syncActive: SyncActive,
): void {
  const { state } = view;
  const { doc } = state;

  const anchorBefore = $from.before(anchorNodeDepth);
  const anchorAfter = $from.after(anchorNodeDepth);

  const tr = state.tr;

  if (direction === 'prev') {
    if (anchorBefore === 0) {
      tr.insert(0, state.schema.nodes.paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, 1));
    } else {
      tr.setSelection(TextSelection.create(tr.doc, anchorBefore - 1));
    }
  } else {
    if (anchorAfter === doc.content.size) {
      tr.insert(anchorAfter, state.schema.nodes.paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, anchorAfter + 1));
    } else {
      tr.setSelection(TextSelection.create(tr.doc, anchorAfter + 1));
    }
  }

  // dispatch 前释放 CodeMirror 焦点，否则 ProseMirror selection 和 CodeMirror 内部光标会脱节
  // （CodeMirror 在 CodeMirror 层面拦截了 ArrowUp/Down 并 maybeEscape，之后还持有焦点）
  const activeElement = document.activeElement;
  if (activeElement && activeElement.classList.contains('cm-content')) {
    (activeElement as HTMLElement).blur();
  }

  view.dispatch(tr);
  view.focus(); // 把焦点还给 ProseMirror，新 selection 就生效了
  syncActive();
}
