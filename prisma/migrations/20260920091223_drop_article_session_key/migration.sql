-- 撤销「一篇文章一个会话」：删掉 `AskSession.articleSessionKey`
--
-- 【为什么是重建表而不是 DROP COLUMN】
-- SQLite 的 `ALTER TABLE ... DROP COLUMN` 不允许删一个**带唯一约束**的列（本列正是 `@unique`），
-- 所以按 Prisma 的标准做法重建：建新表 → 复制数据 → 删旧表 → 改名 → 重建其余索引。
-- 下面的 SQL 是 `prisma migrate diff --from-url <dev.db> --to-schema-datamodel prisma/schema.prisma --script`
-- 的原样输出（照抄而不是手写，是为了与 Prisma 的期望 DDL 逐字一致 —— 手写容易留下永久漂移）。
--
-- 【存量数据】
-- 一列都不删、一行都不动：64 条会话与 185 条消息原样保留（`articleSessionKey` 只是不再有值可言）。
-- 撤销之后粒度回到「一次对话一条会话」，**只影响以后新建的会话**，历史会话各自独立，无需合并或回填。
--
-- 背景与决策记录见 docs/topics/划词问答agent/04-进度与待办.md §二。
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "articleId" TEXT,
    "articleSlug" TEXT,
    "articleTitle" TEXT,
    "quote" TEXT,
    "heading" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'free',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AskSession_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AskSession" ("articleId", "articleSlug", "articleTitle", "createdAt", "heading", "id", "mode", "quote", "updatedAt", "userId") SELECT "articleId", "articleSlug", "articleTitle", "createdAt", "heading", "id", "mode", "quote", "updatedAt", "userId" FROM "AskSession";
DROP TABLE "AskSession";
ALTER TABLE "new_AskSession" RENAME TO "AskSession";
CREATE INDEX "AskSession_userId_updatedAt_idx" ON "AskSession"("userId", "updatedAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
