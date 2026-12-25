-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskUserQuota" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "limitTokens" INTEGER NOT NULL DEFAULT 100000,
    "usedFreeTokens" INTEGER NOT NULL DEFAULT 0,
    "reservedFreeTokens" INTEGER NOT NULL DEFAULT 0,
    "reservedAt" DATETIME,
    "exhaustedAt" DATETIME,
    "exhaustedNotifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskUserQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AskUserQuota" ("createdAt", "exhaustedAt", "exhaustedNotifiedAt", "id", "limitTokens", "updatedAt", "usedFreeTokens", "userId") SELECT "createdAt", "exhaustedAt", "exhaustedNotifiedAt", "id", "limitTokens", "updatedAt", "usedFreeTokens", "userId" FROM "AskUserQuota";
DROP TABLE "AskUserQuota";
ALTER TABLE "new_AskUserQuota" RENAME TO "AskUserQuota";
CREATE UNIQUE INDEX "AskUserQuota_userId_key" ON "AskUserQuota"("userId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
