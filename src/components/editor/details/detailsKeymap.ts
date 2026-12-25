'use client';
// 折叠块键盘插件：把手写判定挂成 ProseMirror 的 handleKeyDown
import { $prose } from '@milkdown/kit/utils';
import { Plugin } from '@milkdown/kit/prose/state';
import { handleDetailsKeyDown } from './handleDetailsKeyDown';

export const detailsKeymap = $prose(() => new Plugin({
  props: { handleKeyDown: handleDetailsKeyDown },
}));
