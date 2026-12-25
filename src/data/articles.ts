import type { SeedArticle } from "@/types";

/**
 * 文章数据 —— P1 静态占位
 * P4 内容阶段：替换为 `await prisma.article.findMany({ where: { published: true } })`
 */
export const SEED_ARTICLES: SeedArticle[] = [
  {
    slug: "rust-rewrite",
    date: "2026-08-21",
    title: "用 Rust 重写我的博客引擎之后，我学到了这些",
    tags: ["rust", "wasm", "性能"],
  },
  {
    slug: "kvstore-lsm",
    date: "2026-08-02",
    title: "从零实现一个 KV 存储：LSM-Tree 入门指南",
    tags: ["go", "分布式", "存储"],
  },
  {
    slug: "terminal-aesthetic",
    date: "2026-07-14",
    title: "终端美学：为什么我依然痴迷 ASCII 与命令行界面",
    tags: ["设计", "terminal", "UX"],
  },
  {
    slug: "css-grid-order",
    date: "2026-06-28",
    title: "CSS 网格的隐形秩序：一个排版实验",
    tags: ["css", "排版"],
  },
  {
    slug: "api-design",
    date: "2026-06-09",
    title: "把 API 设计得恰到好处：命名、一致性与最小惊讶原则",
    tags: ["api", "架构"],
  },
];
