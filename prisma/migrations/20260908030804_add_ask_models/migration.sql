-- CreateTable
CREATE TABLE "AskUserQuota" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "usedFreeTokens" INTEGER NOT NULL DEFAULT 0,
    "exhaustedAt" DATETIME,
    "exhaustedNotifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskUserQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AskFreeModel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "displayName" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "apiModel" TEXT NOT NULL,
    "apiKeyEnv" TEXT NOT NULL,
    "baseUrl" TEXT,
    "monthlyCapTokens" INTEGER NOT NULL,
    "monthlyUsedTokens" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AskSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "postId" TEXT,
    "postSlug" TEXT,
    "postTitle" TEXT,
    "quote" TEXT,
    "heading" TEXT,
    "sectionExcerpt" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'free',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AskSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AskSession_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AskMessage" (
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
    "latencyMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AskMessage_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AskSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AskEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "userId" TEXT,
    "sessionId" TEXT,
    "postSlug" TEXT,
    "payload" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "AskUserQuota_userId_key" ON "AskUserQuota"("userId");

-- CreateIndex
CREATE INDEX "AskSession_userId_updatedAt_idx" ON "AskSession"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "AskMessage_sessionId_createdAt_idx" ON "AskMessage"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "AskEvent_type_createdAt_idx" ON "AskEvent"("type", "createdAt");

-- CreateIndex
CREATE INDEX "AskEvent_userId_createdAt_idx" ON "AskEvent"("userId", "createdAt");
