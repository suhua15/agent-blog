-- CreateTable
CREATE TABLE "AskToolCall" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AskToolCall_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AskToolCall_day_idx" ON "AskToolCall"("day");

-- CreateIndex
CREATE UNIQUE INDEX "AskToolCall_userId_toolName_day_idempotencyKey_key" ON "AskToolCall"("userId", "toolName", "day", "idempotencyKey");
