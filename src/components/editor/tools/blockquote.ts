'use client';
// blockquote 边界键盘交互：
// - Backspace 空 blockquote + 光标在第一个子块开头 → 拆 blockquote（特有逻辑）
// - ArrowUp / ArrowLeft 在 blockquote 内第一个子块开头 → 退出到前面
// - ArrowDown / ArrowRight 在 blockquote 内最后一个子块末尾 → 退出到后面
// 方向键退出逻辑抽到 exitBlockBoundary.ts，这里只负责定位 + 判定边界 + 特化 Backspace
//
// 返回值约定：
//   true  = 我处理了这个按键（包括 dispatch transaction），wrapper 应该 preventDefault
//   false = 不归我管（不在 blockquote 内、选区非空、按的不是目标键…），浏览器/ProseMirror 默认行为继续
import { exitBlockBoundary } from './exitBlockBoundary';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { Node as ProseMirrorNode, ResolvedPos } from '@milkdown/kit/prose/model';

type SyncActive = () => void;

// 向上遍历祖先找最近的 blockquote，返回其深度；没找到返回 -1
function findBlockquoteDepth($from: ResolvedPos): number {
  for (let depth = $from.depth - 1; depth >= 0; depth--) {
    if ($from.node(depth)?.type.name === 'blockquote') return depth;
  }
  return -1;
}

export function handleBlockquoteKeyDown(e: KeyboardEvent, view: EditorView, syncActive: SyncActive): boolean {
  const { state } = view;
  const { selection } = state;
  const { $from } = selection;
  if (!selection.empty) return false;

  const bqDepth = findBlockquoteDepth($from);
  if (bqDepth < 0) return false;
  const bqNode = $from.node(bqDepth);

  // Backspace 在空 blockquote + 光标在第一个子块开头 → 拆 blockquote（blockquote 特化，不抽）
  if (e.key === 'Backspace' && $from.parentOffset === 0 && $from.index(bqDepth) === 0) {
    let isEmpty = true;
    bqNode.forEach((child: ProseMirrorNode) => {
      if (child.textContent !== '') {
        isEmpty = false;
        return false;
      }
      return true;
    });
    if (isEmpty) {
      const tr = state.tr;
      tr.replaceWith($from.before(bqDepth), $from.after(bqDepth), bqNode.content);
      view.dispatch(tr);
      syncActive();
      return true;
    }
  }

  // ArrowUp / ArrowLeft 在 blockquote 第一个子块开头 → 退出到前面
  if ((e.key === 'ArrowUp' || e.key === 'ArrowLeft') && $from.parentOffset === 0 && $from.index(bqDepth) === 0) {
    exitBlockBoundary(view, $from, bqDepth, 'prev', syncActive);
    return true;
  }

  // ArrowDown / ArrowRight 在 blockquote 最后一个子块末尾 → 退出到后面
  if (
    (e.key === 'ArrowDown' || e.key === 'ArrowRight') &&
    $from.parentOffset === $from.parent.content.size &&
    $from.indexAfter(bqDepth) === bqNode.childCount
  ) {
    exitBlockBoundary(view, $from, bqDepth, 'next', syncActive);
    return true;
  }

  return false;
}

// 注册 blockquote 键盘监听的 effect 辅助
// 根据 handleBlockquoteKeyDown 的返回值决定要不要 preventDefault
export function registerBlockquoteKeyHandler(view: EditorView, syncActive: SyncActive) {
  function handleKeyDown(e: KeyboardEvent) {
    const handled = handleBlockquoteKeyDown(e, view, syncActive);
    if (handled) e.preventDefault();
  }
  view.dom.addEventListener('keydown', handleKeyDown);
  return () => view.dom.removeEventListener('keydown', handleKeyDown);
}
