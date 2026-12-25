/**
 * 读文章工具（`read_other_article_section` / `read_current_article_section` / `list_article_sections`）的只读存储端口；
 * `search_article_snippets` 已改用 `RagStore`。只读 `published`，`draftContent` 绝不 select；本模块只 import 类型，客户端只能用 `./contract.ts`。
 */

import type { PrismaClient } from '@/generated/prisma/client';

/** 只声明本层真正用到的那一项能力：注入真实 `prisma` 或探针的替代品都成立 */
export type ArticleReadStore = Pick<PrismaClient, 'article'>;
