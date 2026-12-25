/*
  请求幂等键（P0-5，见 免费路径/02-落地清单.md §P0-5）：
  `AskSessionEvent.clientRequestId` + `(sessionId, clientRequestId)` 复合唯一。

  ⚠️ 这里**不手写 CHECK/回填**：SQLite 的唯一索引把 NULL 视为互不相同，
  于是所有老行（NULL）与不带键的调用都不参与约束 —— 存量无需回填，行为零变化。
*/
-- AlterTable
ALTER TABLE "AskSessionEvent" ADD COLUMN "clientRequestId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AskSessionEvent_sessionId_clientRequestId_key" ON "AskSessionEvent"("sessionId", "clientRequestId");
