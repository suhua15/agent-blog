'use client';
// 加粗 / 斜体 / 删除线的统一翻转：部分带标记则整体加上、全带才整体去掉；空选区时落在标记区间内就整段去掉。
import { toggleMark } from '@milkdown/kit/prose/commands';
import { getMarkRange } from '@milkdown/kit/prose';
import { Plugin, type Command } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';
import type { EditorView } from '@milkdown/kit/prose/view';

/** 生成某个 mark 的翻转命令；当前位置不支持该 mark 时返回 false */
export function toggleMarkInRange(markName: string): Command {
  return (state, dispatch) => {
    const markType = state.schema.marks[markName];
    if (!markType) return false;
    const { selection } = state;
    // 有选区：removeWhenPresent=false 让「部分加粗」的选区点一次变全加粗，再点才全去掉
    if (!selection.empty) {
      return toggleMark(markType, null, { removeWhenPresent: false })(state, dispatch);
    }
    const { $from } = selection;
    const activeMark = markType.isInSet(state.storedMarks ?? $from.marks());
    const range = activeMark ? getMarkRange($from, markType) : undefined;
    if (!activeMark || !range) {
      return toggleMark(markType, null, { removeWhenPresent: false })(state, dispatch);
    }
    // 光标在标记区间内：整段去掉，并清掉 storedMarks，否则接着输入又会把标记挂回来
    dispatch?.(state.tr.removeMark(range.from, range.to, markType).removeStoredMark(markType));
    return true;
  };
}

/** 清除格式：去掉选区内所有行内标记（空选区清 storedMarks），并把文本块转回正文段落 */
export const clearFormatCommand: Command = (state, dispatch) => {
  const { selection, schema } = state;
  const tr = state.tr;
  if (selection.empty) {
    for (const markType of Object.values(schema.marks)) tr.removeStoredMark(markType);
  } else {
    for (const markType of Object.values(schema.marks)) tr.removeMark(selection.from, selection.to, markType);
  }
  // 标题 / 代码块等文本块一并回落成段落（与 setBlockType 命令同语义，但在同一个事务里完成）
  tr.setBlockType(selection.from, selection.to, schema.nodes.paragraph);
  dispatch?.(tr);
  return true;
};

// 与内置 keymap 一致的三组快捷键；altKey 区分 ⌘⌥X（删除线）与 ⌘X
const MARK_SHORTCUTS: ReadonlyArray<{ key: string; altKey: boolean; markName: string }> = [
  { key: 'b', altKey: false, markName: 'strong' },
  { key: 'i', altKey: false, markName: 'emphasis' },
  { key: 'x', altKey: true, markName: 'strike_through' },
];

/** ⌘B / ⌘I / ⌘⌥X 走同一套翻转语义；内置 keymap 排在插件列表末尾，这里先命中 */
export const markToggleKeymap = $prose(
  () =>
    new Plugin({
      props: {
        handleKeyDown(view: EditorView, event: KeyboardEvent) {
          if (!(event.metaKey || event.ctrlKey) || event.shiftKey) return false;
          const shortcut = MARK_SHORTCUTS.find(
            (item) => item.key === event.key.toLowerCase() && item.altKey === event.altKey,
          );
          if (!shortcut) return false;
          return toggleMarkInRange(shortcut.markName)(view.state, view.dispatch);
        },
      },
    }),
);
