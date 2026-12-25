-- CreateTable
CREATE TABLE "AskSurfaceEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "surfaceOp" TEXT NOT NULL DEFAULT 'append',
    "shadowedSeqs" TEXT,
    "shadowSpanStart" INTEGER,
    "shadowSpanEnd" INTEGER,
    "role" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "userMessageId" TEXT,
    "stepIndex" INTEGER,
    "sourceKind" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AskSurfaceEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AskSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AskSurfaceEvent_sessionId_userMessageId_idx" ON "AskSurfaceEvent"("sessionId", "userMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "AskSurfaceEvent_sessionId_seq_key" ON "AskSurfaceEvent"("sessionId", "seq");
