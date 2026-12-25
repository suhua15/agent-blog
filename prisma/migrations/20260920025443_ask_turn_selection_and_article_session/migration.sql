-- 选区进轮次 + 一篇文章一个会话（2026-09-20）
--
-- 【为什么手写而不是用 migrate dev 生成】与上一支改名迁移同一理由：先用 `migrate diff` 取 Prisma 的
-- **目标 DDL**，再手工补全列映射，让「改结构」与「搬数据」都在同一份可逐句审读的 SQL 里。
-- 复现方式：
--   pnpm prisma migrate diff --from-url "file:<abs>/prisma/dev.db" \
--     --to-schema-datamodel prisma/schema.prisma --script
--
-- 三处变更：
-- 1. `AskMessage` 增三列选区。此前选区只存在会话级，而弹窗开着时用户仍可继续划词（`.mask` 是
--    `pointer-events: none` 的可穿透遮罩），会话级选区只会被**静默替换** —— 自费路径的 system prompt
--    逐轮漂移（前缀缓存作废、提示词与库中记录对不上），免费路径更隐蔽（请求体里本就没有选区，
--    服务端照旧按会话组装 → 只有顶部引用条变了）。落成「每轮一列」后，这一轮问的是哪一段可查。
-- 2. `AskSession` 增 `articleSessionKey`：`userId + ':' + articleId`，唯一约束落在本列
--    （不用 `@@unique([userId, articleId])`：`articleId` 是 `ON DELETE SET NULL` 的可变列，
--    文章一删它就成 null，那条约束对存量行会静默失效）。
-- 3. `AskSession` 删 `sectionExcerpt`：摘录改由免费路径**每轮现算**（原来在创建会话时算一次，
--    选区换一段它就过期），落到 `AskMessage.selectionExcerpt`；自费路径不预塞（交给本地工具读取）。
--
-- 【存量数据】`articleSessionKey` 一律为 NULL —— SQLite 把多个 NULL 视为彼此不同，唯一索引因此
-- 不与历史冲突，迁移不动一行历史；旧会话保持只读，**不做合并**（合并会伪造时序，并打乱
-- `AskStep.userMessageId` 的锚点与每轮的额度/用量归属）。被删的 `sectionExcerpt` 是会话建立时的
-- 上下文快照，属于可再生成的临时数据。

-- AlterTable
ALTER TABLE "AskMessage" ADD COLUMN "selectionExcerpt" TEXT;
ALTER TABLE "AskMessage" ADD COLUMN "selectionHeading" TEXT;
ALTER TABLE "AskMessage" ADD COLUMN "selectionQuote" TEXT;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "articleId" TEXT,
    "articleSlug" TEXT,
    "articleTitle" TEXT,
    "articleSessionKey" TEXT,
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
CREATE UNIQUE INDEX "AskSession_articleSessionKey_key" ON "AskSession"("articleSessionKey");
CREATE INDEX "AskSession_userId_updatedAt_idx" ON "AskSession"("userId", "updatedAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
