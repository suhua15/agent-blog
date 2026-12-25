-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "model" TEXT,
    "provider" TEXT,
    "protocol" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "cachedTokens" INTEGER DEFAULT 0,
    "costCnyMicro" INTEGER,
    "estimated" BOOLEAN NOT NULL DEFAULT false,
    "aborted" BOOLEAN NOT NULL DEFAULT false,
    "latencyMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AskMessage_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AskSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AskMessage" ("cachedTokens", "content", "costCnyMicro", "createdAt", "estimated", "id", "inputTokens", "latencyMs", "model", "outputTokens", "protocol", "provider", "role", "sessionId") SELECT "cachedTokens", "content", "costCnyMicro", "createdAt", "estimated", "id", "inputTokens", "latencyMs", "model", "outputTokens", "protocol", "provider", "role", "sessionId" FROM "AskMessage";
DROP TABLE "AskMessage";
ALTER TABLE "new_AskMessage" RENAME TO "AskMessage";
CREATE INDEX "AskMessage_sessionId_createdAt_idx" ON "AskMessage"("sessionId", "createdAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
