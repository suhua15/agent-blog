'use client';
// 工具栏激活态计算：根据当前选区/光标位置，计算哪些格式按钮应该高亮
import type { EditorView } from '@milkdown/kit/prose/view';

// ProseMirror schema 名 → 工具栏按钮 key 的映射
export const MARK_KEY_BY_NAME: Record<string, string> = {
  strong: 'strong',
  emphasis: 'em',
  inlineCode: 'code',
  strike_through: 'strikethrough',
  link: 'link',
};

export const BLOCK_KEY_BY_NAME: Record<string, string> = {
  blockquote: 'quote',
  bullet_list: 'bulletList',
  ordered_list: 'orderedList',
};

// 依据当前选区/光标位置计算激活的格式按钮集合
export function computeActiveKeys(view: EditorView): Set<string> {
  const { state } = view;
  const { selection } = state;
  const active = new Set<string>();

  for (const [markName, key] of Object.entries(MARK_KEY_BY_NAME)) {
    const markType = state.schema.marks[markName];
    if (!markType) continue;
    // 空选区只认 storedMarks：它刚被去掉标记时才是权威值，与文档里的 mark 取并集会让按钮永远亮着
    const hasMark = selection.empty
      ? (state.storedMarks ?? selection.$from.marks()).some((mark) => mark.type === markType)
      : state.doc.rangeHasMark(selection.from, selection.to, markType);
    if (hasMark) active.add(key);
  }

  for (let depth = selection.$from.depth; depth >= 0; depth--) {
    const node = selection.$from.node(depth);
    if (!node) continue;
    if (node.type.name === 'heading') {
      const level = node.attrs.level as number;
      if (level >= 1 && level <= 3) active.add(`h${level}`);
    }
    const blockKey = BLOCK_KEY_BY_NAME[node.type.name];
    if (blockKey) active.add(blockKey);
  }

  return active;
}

// 获取当前光标所在 heading 级别（0 表示不是 heading）
export function getHeadingLevel(view: EditorView): number {
  const { selection } = view.state;
  for (let depth = selection.$from.depth; depth >= 0; depth--) {
    const node = selection.$from.node(depth);
    if (node?.type.name === 'heading') {
      return node.attrs.level as number;
    }
  }
  return 0;
}

// 获取当前光标上的 link href（用于 link popover 回显）
export function getActiveLinkHref(view: EditorView): string | null {
  const { state } = view;
  const { selection } = state;
  if (!selection.empty) return null;
  const linkMark = state.schema.marks.link;
  if (!linkMark) return null;
  const activeLink = [...selection.$from.marks(), ...(state.storedMarks ?? [])].find(
    (mark) => mark.type === linkMark,
  );
  return activeLink?.attrs.href ?? null;
}
