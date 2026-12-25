/*
  在途持有改版：从「聚合数」换成「逐笔登记」（P0-20，见 docs/topics/划词问答agent/免费路径/02-落地清单.md §P0-20）。

  * 新建 `AskUserQuotaReservation`：**一行一笔**持有，各自带 `expiresAt`（判废线）与 `closedAt`（结清时刻）。
    可用额度 = `limitTokens − usedFreeTokens − Σ(未结清且未过期)` —— 判废是**读侧过滤**（纯读，写不进去也不会误判）。
  * 删 `AskUserQuota.reservedFreeTokens` / `reservedAt`：聚合数说不清「哪一笔是谁的」⇒ 回收只能整行清零、
    判据只能用「最近一次预扣时间」。开发库那 1 行额度记录的这两列是 0 / NULL（无在飞持有），删掉不丢账。
  * 复合外键 `(userId, period) → AskUserQuota(userId, period)`：持有脱离不了它所属的那一行额度，
    也是「这笔挂在哪个周期」的唯一来源。
  * ⚠️ 删列在 SQLite 只能整表重建（建新表 → 拷数据 → `DROP TABLE` → 改名），所以 `foreign_keys=OFF`
    那几行是必需的，别手删；重建用同一事务包住，中途失败不会留下半个表。
*/

-- CreateTable
CREATE TABLE "AskUserQuotaReservation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "tokens" INTEGER NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "closedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AskUserQuotaReservation_userId_period_fkey" FOREIGN KEY ("userId", "period") REFERENCES "AskUserQuota" ("userId", "period") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskUserQuota" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "limitTokens" INTEGER NOT NULL,
    "usedFreeTokens" INTEGER NOT NULL DEFAULT 0,
    "exhaustedAt" DATETIME,
    "exhaustedNotifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskUserQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AskUserQuota" ("createdAt", "exhaustedAt", "exhaustedNotifiedAt", "id", "limitTokens", "period", "updatedAt", "usedFreeTokens", "userId") SELECT "createdAt", "exhaustedAt", "exhaustedNotifiedAt", "id", "limitTokens", "period", "updatedAt", "usedFreeTokens", "userId" FROM "AskUserQuota";
DROP TABLE "AskUserQuota";
ALTER TABLE "new_AskUserQuota" RENAME TO "AskUserQuota";
CREATE INDEX "AskUserQuota_period_idx" ON "AskUserQuota"("period");
CREATE UNIQUE INDEX "AskUserQuota_userId_period_key" ON "AskUserQuota"("userId", "period");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "AskUserQuotaReservation_userId_period_closedAt_idx" ON "AskUserQuotaReservation"("userId", "period", "closedAt");
