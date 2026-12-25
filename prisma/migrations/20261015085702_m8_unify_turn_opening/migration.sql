-- M8 合一（docs/topics/划词问答agent/免费路径/02-落地清单.md §M8）：
-- ① `AskSession.id` 去掉 `@default(cuid())`（客户端铸严格 UUID，指定主键本来就是这条 DDL 的形态，无语句变化）；
-- ② 加 `envelopeSeed`（不可信信封的种子，服务端铸、绝不下发）。
-- 存量 113 行**逐行回填随机种子**：常量或空值会让老会话的定界令牌变成可预测值（等于围栏失效）。
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "envelopeSeed" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "articleId" TEXT,
    "articleSlug" TEXT,
    "articleTitle" TEXT,
    "quote" TEXT,
    "heading" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'free',
    "eventFormatVersion" INTEGER NOT NULL DEFAULT 1,
    "activeRequestId" TEXT,
    "activeSince" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AskSession_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AskSession" ("activeRequestId", "activeSince", "articleId", "articleSlug", "articleTitle", "createdAt", "envelopeSeed", "eventFormatVersion", "heading", "id", "mode", "quote", "updatedAt", "userId") SELECT "activeRequestId", "activeSince", "articleId", "articleSlug", "articleTitle", "createdAt", lower(hex(randomblob(16))), "eventFormatVersion", "heading", "id", "mode", "quote", "updatedAt", "userId" FROM "AskSession";
DROP TABLE "AskSession";
ALTER TABLE "new_AskSession" RENAME TO "AskSession";
CREATE INDEX "AskSession_userId_updatedAt_idx" ON "AskSession"("userId", "updatedAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
