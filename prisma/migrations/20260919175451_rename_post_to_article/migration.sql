-- 把「文章」这一域从 Post 改名到 Article：表名 / 列名 / 索引名 / 外键约束名一起对齐。
--
-- 【为什么这个文件是手写的，而不是 `prisma migrate dev` 生成后就提交】
-- Prisma **不识别「改名」**：它会把 `model Post` → `model Article` 理解成「删掉 Post、新建 Article」，
-- 生成的迁移里是 DROP TABLE + CREATE TABLE，且 INSERT 的列清单**漏掉** postId / postSlug / postTitle
-- 三列（见 `prisma migrate diff --from-migrations … --to-schema-datamodel … --script` 的输出）——
-- 直接应用会把文章、标签关联、评论、会话、埋点五张表的数据清空。
--
-- 本文件的做法：**照抄 Prisma 期望的目标形状**（表名、列名、索引名、约束名一个不差，漂移检查因此为 0），
-- 只把 `INSERT … SELECT` 的列映射补全，做到「形状与 schema 完全一致 + 数据一行不丢」。
-- 形状来源（可复现）：
--   pnpm prisma migrate diff --from-migrations prisma/migrations \
--     --to-schema-datamodel prisma/schema.prisma --shadow-database-url file:/tmp/shadow.db --script
-- 方案、备份与验收见 docs/topics/文章命名统一方案.md。
--
-- ⚠️ 改这个文件前先读上面那段：任何「优化成 ALTER TABLE RENAME」的念头都会让约束名（如
--    `Comment_articleId_fkey`）与 Prisma 的期望不符，下一次 `migrate dev` 就会报差异。

-- 外键暂时关闭：五张表要整体重排，中间状态一定会出现「引用了一张已经不存在的表」。
-- 与 Prisma 自己生成的 RedefineTables 块同一写法（defer 到提交时再校验）。
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

-- ── Article（原 Post）：16 行，正文都在这一张表上，必须逐列搬运 ──────────────
CREATE TABLE "new_Article" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "draftContent" TEXT,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Article" ("id", "slug", "title", "content", "draftContent", "published", "createdAt", "updatedAt")
SELECT "id", "slug", "title", "content", "draftContent", "published", "createdAt", "updatedAt" FROM "Post";
DROP TABLE "Post";
ALTER TABLE "new_Article" RENAME TO "Article";
CREATE UNIQUE INDEX "Article_slug_key" ON "Article"("slug");

-- ── ArticleTag（原 PostTag）：复合主键与两个外键都要换成新名字 ────────────────
CREATE TABLE "new_ArticleTag" (
    "articleId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,

    PRIMARY KEY ("articleId", "tagId"),
    CONSTRAINT "ArticleTag_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArticleTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ArticleTag" ("articleId", "tagId") SELECT "postId", "tagId" FROM "PostTag";
DROP TABLE "PostTag";
ALTER TABLE "new_ArticleTag" RENAME TO "ArticleTag";

-- ── Comment：只有 postId → articleId 一列改名，值必须带走 ────────────────────
CREATE TABLE "new_Comment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "articleId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Comment_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Comment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Comment" ("id", "articleId", "userId", "content", "status", "createdAt")
SELECT "id", "postId", "userId", "content", "status", "createdAt" FROM "Comment";
DROP TABLE "Comment";
ALTER TABLE "new_Comment" RENAME TO "Comment";
CREATE INDEX "Comment_articleId_status_idx" ON "Comment"("articleId", "status");

-- ── AskSession：三列改名（postId / postSlug / postTitle），63 行会话全靠这一步 ──
CREATE TABLE "new_AskSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "articleId" TEXT,
    "articleSlug" TEXT,
    "articleTitle" TEXT,
    "quote" TEXT,
    "heading" TEXT,
    "sectionExcerpt" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'free',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AskSession_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AskSession" ("id", "userId", "articleId", "articleSlug", "articleTitle", "quote", "heading", "sectionExcerpt", "mode", "createdAt", "updatedAt")
SELECT "id", "userId", "postId", "postSlug", "postTitle", "quote", "heading", "sectionExcerpt", "mode", "createdAt", "updatedAt" FROM "AskSession";
DROP TABLE "AskSession";
ALTER TABLE "new_AskSession" RENAME TO "AskSession";
CREATE INDEX "AskSession_userId_updatedAt_idx" ON "AskSession"("userId", "updatedAt");

-- ── AskEvent：埋点列 postSlug → articleSlug（append-only，历史行原样保留） ────
CREATE TABLE "new_AskEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "userId" TEXT,
    "sessionId" TEXT,
    "articleSlug" TEXT,
    "payload" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_AskEvent" ("id", "type", "userId", "sessionId", "articleSlug", "payload", "createdAt")
SELECT "id", "type", "userId", "sessionId", "postSlug", "payload", "createdAt" FROM "AskEvent";
DROP TABLE "AskEvent";
ALTER TABLE "new_AskEvent" RENAME TO "AskEvent";
CREATE INDEX "AskEvent_type_createdAt_idx" ON "AskEvent"("type", "createdAt");
CREATE INDEX "AskEvent_userId_createdAt_idx" ON "AskEvent"("userId", "createdAt");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
