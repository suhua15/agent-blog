'use client';
// 工具栏静态配置：按钮定义、分组、heading 选项
// run 回调需要组件级依赖（runCommand、state setter 等），通过 createToolbarTools 工厂注入
import {
  toggleInlineCodeCommand,
  wrapInBulletListCommand,
  wrapInOrderedListCommand,
  insertHrCommand,
} from '@milkdown/kit/preset/commonmark';
import { undoCommand, redoCommand } from '@milkdown/kit/plugin/history';
import {
  Bold,
  Italic,
  Code2,
  Quote,
  Link2,
  Image as ImageIcon,
  Heading,
  List,
  ListOrdered,
  Table as TableIcon,
  Undo2,
  Redo2,
  Code,
  Strikethrough,
  Minus,
  RemoveFormatting,
  ChevronsDownUp,
  type LucideIcon,
} from 'lucide-react';
import { clearFormatCommand, toggleMarkInRange } from './markToggle';

export const TABLE_TEMPLATE = '\n| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n';

export const headingLevels = [
  { level: 0, label: '正文', desc: '普通文本' },
  { level: 1, label: 'H1', desc: '一级标题' },
  { level: 2, label: 'H2', desc: '二级标题' },
  { level: 3, label: 'H3', desc: '三级标题' },
  { level: 4, label: 'H4', desc: '四级标题' },
  { level: 5, label: 'H5', desc: '五级标题' },
  { level: 6, label: 'H6', desc: '六级标题' },
];

// 在哪些按钮后面插竖线分隔符
export const groupAfter = new Set(['redo', 'clearFormat', 'image', 'hr', 'heading']);

export interface ToolbarTool {
  key: string;
  label: string;
  Icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
}

// 动态依赖：需要组件提供的回调
export interface ToolbarDeps {
  runCommand: (command: unknown, payload?: unknown) => void;
  toggleQuote: () => void;
  insertCodeBlock: () => void;
  insertTable: () => void;
  insertDetailsBlock: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onHeadingClick: () => void;
  onLinkClick: () => void;
  onImageClick: () => void;
}

// 工厂函数：注入动态依赖，生成完整的工具栏按钮数组
export function createToolbarTools(deps: ToolbarDeps): ToolbarTool[] {
  const { runCommand, toggleQuote, insertCodeBlock, insertTable, insertDetailsBlock, canUndo, canRedo, onHeadingClick, onLinkClick, onImageClick } = deps;
  return [
    { key: 'undo', label: '撤销 (⌘Z)', Icon: Undo2, run: () => runCommand(undoCommand), disabled: !canUndo },
    { key: 'redo', label: '重做 (⌘⇧Z)', Icon: Redo2, run: () => runCommand(redoCommand), disabled: !canRedo },
    { key: 'strong', label: '粗体 (⌘B)', Icon: Bold, run: () => runCommand(toggleMarkInRange('strong')) },
    { key: 'em', label: '斜体 (⌘I)', Icon: Italic, run: () => runCommand(toggleMarkInRange('emphasis')) },
    { key: 'strikethrough', label: '删除线 (⌘⌥X)', Icon: Strikethrough, run: () => runCommand(toggleMarkInRange('strike_through')) },
    { key: 'code', label: '行内代码 (⌘E)', Icon: Code2, run: () => runCommand(toggleInlineCodeCommand) },
    { key: 'clearFormat', label: '清除格式', Icon: RemoveFormatting, run: () => runCommand(clearFormatCommand) },
    { key: 'quote', label: '引用', Icon: Quote, run: toggleQuote },
    { key: 'link', label: '链接 (⌘K)', Icon: Link2, run: onLinkClick },
    { key: 'image', label: '图片 (支持粘贴)', Icon: ImageIcon, run: onImageClick },
    { key: 'codeBlock', label: '代码块', Icon: Code, run: insertCodeBlock },
    { key: 'hr', label: '水平线', Icon: Minus, run: () => runCommand(insertHrCommand) },
    { key: 'details', label: '折叠块', Icon: ChevronsDownUp, run: insertDetailsBlock },
    { key: 'heading', label: '标题', Icon: Heading, run: onHeadingClick },
    { key: 'bulletList', label: '无序列表', Icon: List, run: () => runCommand(wrapInBulletListCommand) },
    { key: 'orderedList', label: '有序列表', Icon: ListOrdered, run: () => runCommand(wrapInOrderedListCommand) },
    { key: 'table', label: '表格', Icon: TableIcon, run: insertTable },
  ];
}
