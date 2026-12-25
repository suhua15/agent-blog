-- `surfaceOp` 由裸字面量（`'append'` / `'replace'`）改成 JSON 对象（`Json?` 列）
--
-- 1) 先规范化旧值再重建表：裸字面量不是合法 JSON，`Json` 列读它会反序列化失败。
--    两条 UPDATE 幂等：已规范化的库上不命中任何行。
-- 2) 重建表期间视图 `AskSessionEventReadable` 会悬空（它引用这张表），先摘掉再按原定义建回。

DROP VIEW IF EXISTS AskSessionEventReadable;

UPDATE "AskSessionEvent" SET "surfaceOp" = '{"op":"append"}' WHERE "surfaceOp" = 'append';
UPDATE "AskSessionEvent" SET "surfaceOp" = '{"op":"replace","startSeq":0,"endSeq":0}' WHERE "surfaceOp" = 'replace';

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AskSessionEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "time" DATETIME NOT NULL,
    "type" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "surfaceOp" JSONB,
    "sourceEventSeqs" TEXT,
    "ignorable" BOOLEAN NOT NULL DEFAULT false,
    "turn" INTEGER,
    "step" INTEGER,
    "clientRequestId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AskSessionEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AskSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AskSessionEvent" ("clientRequestId", "createdAt", "data", "id", "ignorable", "seq", "sessionId", "sourceEventSeqs", "step", "surfaceOp", "time", "turn", "type") SELECT "clientRequestId", "createdAt", "data", "id", "ignorable", "seq", "sessionId", "sourceEventSeqs", "step", "surfaceOp", "time", "turn", "type" FROM "AskSessionEvent";
DROP TABLE "AskSessionEvent";
ALTER TABLE "new_AskSessionEvent" RENAME TO "AskSessionEvent";
CREATE INDEX "AskSessionEvent_sessionId_turn_step_idx" ON "AskSessionEvent"("sessionId", "turn", "step");
CREATE UNIQUE INDEX "AskSessionEvent_sessionId_seq_key" ON "AskSessionEvent"("sessionId", "seq");
CREATE UNIQUE INDEX "AskSessionEvent_sessionId_clientRequestId_key" ON "AskSessionEvent"("sessionId", "clientRequestId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

CREATE VIEW AskSessionEventReadable AS
SELECT
  id,
  sessionId,
  seq,
  datetime(time / 1000, 'unixepoch', '+8 hours')      AS timeUtc8,      -- 事件**发生**时刻（东八区）
  type,
  data,
  surfaceOp,
  sourceEventSeqs,
  ignorable,
  turn,
  step,
  datetime(createdAt / 1000, 'unixepoch', '+8 hours') AS createdUtc8    -- 服务端**收到**该行的时刻（东八区）
FROM AskSessionEvent;
