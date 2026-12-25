/* 共享类型定义 */

/**
 * 种子夹具（`src/data/*` → `prisma/seed.ts` 的输入形状）
 *
 * ⚠️ **刻意不叫 `Article`**：Prisma 生成的 `Article` 是另一套形状（带 id / content / published / …）。
 * 两者同名不同形、又分处不同模块，`tsc` 不会报警 —— 那正是本仓要消灭的「同一个词指两样东西」。
 */
export interface SeedArticle {
  slug: string;
  date: string;
  title: string;
  tags: string[];
}

export interface Project {
  slug: string;
  name: string;
  lang: string;
  desc: string;
  tags: string[];
}

export interface Stat {
  num: number | string;
  suffix: string;
  label: string;
}

/** 会话用户（P2 认证阶段与 /api/auth/me 对齐） */
export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

/** 文章相邻引用（上一篇/下一篇）卡片数据 */
export interface ReferenceCard {
  slug: string;
  title: string;
  date: string;
}

/** 伪终端行片段着色类型 */
export type TerminalType = 'comment' | 'keyword' | 'command' | 'string' | 'highlight';

export interface TerminalSegment {
  text: string;
  type?: TerminalType;
}

export interface TerminalLine {
  /** 非空行必须提供片段（纯内容，间距/对齐由渲染层处理，勿写空格或 Tab） */
  segments?: TerminalSegment[];
  /** 空行占位 */
  blank?: boolean;
  /** 行首缩进（ch 单位，替代手动空格） */
  indent?: number;
  /** 注释列对齐：comment 片段对齐到第 N 列（终端列对齐，替代 Tab/空格） */
  commentCol?: number;
  /** 行尾显示闪烁光标（最后一行用） */
  cursor?: boolean;
}