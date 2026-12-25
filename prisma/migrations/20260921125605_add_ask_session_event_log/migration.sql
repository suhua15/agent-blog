-- CreateTable
CREATE TABLE "AskSessionEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "time" DATETIME NOT NULL,
    "type" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "surfaceOp" TEXT,
    "sourceEventSeqs" TEXT,
    "ignorable" BOOLEAN NOT NULL DEFAULT false,
    "turn" INTEGER,
    "step" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AskSessionEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AskSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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
    "eventFormatVersion" INTEGER NOT NULL DEFAULT 1,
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

-- CreateIndex
CREATE INDEX "AskSessionEvent_sessionId_turn_step_idx" ON "AskSessionEvent"("sessionId", "turn", "step");

-- CreateIndex
CREATE UNIQUE INDEX "AskSessionEvent_sessionId_seq_key" ON "AskSessionEvent"("sessionId", "seq");
