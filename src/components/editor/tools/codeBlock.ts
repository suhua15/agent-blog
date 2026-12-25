'use client';
// code_block 键盘交互：Ctrl/⌘+A 只选本块；Backspace 在空块转 paragraph；方向键在块首尾退出（退出判定见 exitBlockBoundary.ts）。
// 返回值约定：true = 已处理（本文件注册的监听会 preventDefault）；false = 不归我管，浏览器/ProseMirror 默认行为继续。
import { setBlockType } from '@milkdown/kit/prose/commands';
import { TextSelection } from '@milkdown/kit/prose/state';
import { exitBlockBoundary } from './exitBlockBoundary';
import type { EditorView } from '@milkdown/kit/prose/view';

type SyncActive = () => void;

export function handleCodeBlockKeyDown(e: KeyboardEvent, view: EditorView, syncActive: SyncActive): boolean {
  const { state } = view;
  const { selection } = state;
  const { $from } = selection;
  const parent = $from.parent;
  if (parent.type.name !== 'code_block') return false;

  // Ctrl（Windows/Linux）/ ⌘（macOS）+ A 只选本块正文：此刻焦点不在代码块的 CodeMirror 上时，
  // 按键会漏给浏览器，选中的是整篇文章。空块无可选内容，也不许升级成整篇 → 一律 return true。
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
    const start = $from.start();
    const end = $from.end();
    if (selection.to > end) return false; // 选区已跨出本块 → 交回默认行为
    if (start !== end && (selection.from !== start || selection.to !== end)) {
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, start, end)).scrollIntoView());
      syncActive();
    }
    return true;
  }

  if (!selection.empty) return false;

  // Backspace 在空 code_block 内 → 转 paragraph（code_block 特化，不抽）
  if (e.key === 'Backspace' && $from.parentOffset === 0 && parent.textContent === '') {
    setBlockType(state.schema.nodes.paragraph)(state, view.dispatch, view);
    view.focus();
    syncActive();
    return true;
  }

  // code_block 没有子块结构：$from.parent 就是目标节点，depth = $from.depth
  const anchorDepth = $from.depth;

  // ArrowUp / ArrowLeft 在 code_block 开头 → 退出到前面
  if ((e.key === 'ArrowUp' || e.key === 'ArrowLeft') && $from.parentOffset === 0) {
    exitBlockBoundary(view, $from, anchorDepth, 'prev', syncActive);
    return true;
  }

  // ArrowDown / ArrowRight 在 code_block 末尾 → 退出到后面
  if ((e.key === 'ArrowDown' || e.key === 'ArrowRight') && $from.parentOffset === parent.content.size) {
    exitBlockBoundary(view, $from, anchorDepth, 'next', syncActive);
    return true;
  }

  return false;
}

// 注册 code_block 键盘监听的 effect 辅助
// 根据 handleCodeBlockKeyDown 的返回值决定要不要 preventDefault
export function registerCodeBlockKeyHandler(view: EditorView, syncActive: SyncActive) {
  function handleKeyDown(e: KeyboardEvent) {
    const handled = handleCodeBlockKeyDown(e, view, syncActive);
    if (handled) e.preventDefault();
  }
  view.dom.addEventListener('keydown', handleKeyDown);
  return () => view.dom.removeEventListener('keydown', handleKeyDown);
}
