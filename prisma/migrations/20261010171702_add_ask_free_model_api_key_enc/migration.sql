-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskFreeModel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "displayName" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "apiModel" TEXT NOT NULL,
    "apiKeyEnc" TEXT,
    "apiKeyEnv" TEXT,
    "baseUrl" TEXT,
    "monthlyCapTokens" INTEGER NOT NULL,
    "monthlyUsedTokens" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_AskFreeModel" ("apiKeyEnv", "apiModel", "baseUrl", "createdAt", "displayName", "enabled", "id", "monthlyCapTokens", "monthlyUsedTokens", "provider", "sort", "updatedAt") SELECT "apiKeyEnv", "apiModel", "baseUrl", "createdAt", "displayName", "enabled", "id", "monthlyCapTokens", "monthlyUsedTokens", "provider", "sort", "updatedAt" FROM "AskFreeModel";
DROP TABLE "AskFreeModel";
ALTER TABLE "new_AskFreeModel" RENAME TO "AskFreeModel";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
