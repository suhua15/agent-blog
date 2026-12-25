import type { TerminalLine } from '@/types';

/**
 * 关于页伪终端内容 —— P1 静态数据
 * 约定：文本为纯内容，不写空格；片段间距由 CSS（1ch）控制，缩进用 indent 属性
 * P4 内容阶段：可改为从数据库/配置文件读取
 */
export const ABOUT: TerminalLine[] = [
  {
    segments: [{ text: '# suhua.md — 一个正在编码的人类', type: 'comment' }],
  },
  {
    segments: [
      { text: '$', type: 'keyword' },
      { text: 'cat about.txt', type: 'command' },
    ],
  },
  {
    indent: 2,
    segments: [{ text: '你好，我是' }, { text: 'suhua', type: 'string' }, { text: '—— 全栈开发者 / 开源爱好者。' }],
  },
  {
    indent: 2,
    segments: [{ text: '白天写业务代码，晚上折腾编译器、数据库和一切' }],
  },
  { indent: 2, segments: [{ text: '跑得慢、看起来酷的东西。' }] },
  { blank: true },
  {
    segments: [
      { text: '$', type: 'keyword' },
      { text: 'stack --status', type: 'command' },
    ],
  },
  {
    indent: 2,
    commentCol: 24,
    segments: [
      { text: '✓', type: 'highlight' },
      { text: 'TypeScript / React' },
      { text: '# 前端主力', type: 'comment' },
    ],
  },
  {
    indent: 2,
    commentCol: 24,
    segments: [{ text: '✓', type: 'highlight' }, { text: 'Go / Rust' }, { text: '# 后端与系统', type: 'comment' }],
  },
  {
    indent: 2,
    commentCol: 24,
    segments: [{ text: '✓', type: 'highlight' }, { text: 'PostgreSQL / Redis' }, { text: '# 数据', type: 'comment' }],
  },
  {
    indent: 2,
    commentCol: 24,
    segments: [
      { text: '✓', type: 'highlight' },
      { text: 'Neovim / tmux / Linux' },
      { text: '# 日常', type: 'comment' },
    ],
  },
  { blank: true },
  {
    segments: [
      { text: '$', type: 'keyword' },
      { text: 'philosophy --summary', type: 'command' },
    ],
  },
  { indent: 2, segments: [{ text: '「少即是多，慢即是快。」', type: 'string' }] },
  { blank: true },
  {
    segments: [
      { text: '$', type: 'keyword' },
      { text: 'exit', type: 'command' },
      { text: '# 有缘江湖再见', type: 'comment' },
    ],
  },
  { segments: [{ text: '❯', type: 'highlight' }], cursor: true },
];
