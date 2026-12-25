/*
  未上线、无线上用户，**额度行不迁移**（拍板见 免费路径/02-落地清单.md §P0-13）：
  旧行的 `limitTokens` 是「终身」口径、又没有周期键，搬过来也无处寻址；
  新行由代码按 `(userId, period)` 惰性 upsert 随时建出，`limitTokens` 取当时的配置快照。
*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskUserQuota" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "limitTokens" INTEGER NOT NULL,
    "usedFreeTokens" INTEGER NOT NULL DEFAULT 0,
    "reservedFreeTokens" INTEGER NOT NULL DEFAULT 0,
    "reservedAt" DATETIME,
    "exhaustedAt" DATETIME,
    "exhaustedNotifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskUserQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
DELETE FROM "AskUserQuota";
DROP TABLE "AskUserQuota";
ALTER TABLE "new_AskUserQuota" RENAME TO "AskUserQuota";
CREATE INDEX "AskUserQuota_period_idx" ON "AskUserQuota"("period");
CREATE UNIQUE INDEX "AskUserQuota_userId_period_key" ON "AskUserQuota"("userId", "period");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
