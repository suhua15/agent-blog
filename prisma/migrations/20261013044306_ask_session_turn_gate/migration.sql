/*
  同会话并发闸（P0-21，见 免费路径/02-落地清单.md §P0-21）：
  `AskSession.activeRequestId` + `activeSince` —— 「同一会话同时只许一轮在飞」。

  ⚠️ 没有任何唯一约束 / CHECK 要加：判据是一条**条件写**
  （`WHERE activeRequestId IS NULL OR activeSince < 截止时刻`），原子性由单条 UPDATE 自己给。
  两列**同时为空或同时有值**，所以 `activeRequestId IS NULL` 就等价于「没有在飞的轮」。
  老行两列都是 NULL ⇒ 存量无需回填，行为与加闸前一致。
*/
-- AlterTable
ALTER TABLE "AskSession" ADD COLUMN "activeRequestId" TEXT;
ALTER TABLE "AskSession" ADD COLUMN "activeSince" DATETIME;
