-- 「看得懂时间」的读侧视图（背景与用法见 docs/topics/踩坑记录/04-数据库与运维.md）
--
-- 【为什么用视图而不是把列改成文本】Prisma 对 SQLite 的 `DateTime` 只有 **INTEGER 毫秒**这一种表示；
-- 把列改成 `YYYY-MM-DD HH:mm:ss` 文本后，客户端读该列会 `Could not convert value … to a Date`
-- （按毫秒解释也会得到 1970 年附近的怪值）—— 投影、读端点、审计面板全吃这列，改了就全线崩。
-- 格式化属于**读侧**：视图只存这句查询，不存数据、不占空间、永远与基表同步。
--
-- 【为什么列序与基表一致】照 `AskSessionEvent` 的原列序排列（id, sessionId, seq, time, type, data,
-- surfaceOp, sourceEventSeqs, ignorable, turn, step, createdAt），排查时可以在两张对象之间直接横向对读；
-- 只有两个时间列**就地**换成人话，其余列名与位置逐字不变。
--
-- 【幂等】先 DROP 再建：迁移本身只跑一次，但本地可能已手工建过同名视图（2026-09-23 之前）。
-- 【不会被当成 drift】Prisma 6 默认不管理 view（实测 `prisma db pull --print` 不列视图）。

DROP VIEW IF EXISTS AskSessionEventReadable;

CREATE VIEW AskSessionEventReadable AS
SELECT
  id,
  sessionId,
  seq,
  datetime(time / 1000, 'unixepoch', 'localtime')      AS timeLocal,     -- 事件**发生**时刻（本地时区；基表 time 是 INTEGER 毫秒）
  type,
  data,
  surfaceOp,
  sourceEventSeqs,
  ignorable,
  turn,
  step,
  datetime(createdAt / 1000, 'unixepoch', 'localtime') AS createdLocal   -- 服务端**收到**该行的时刻
FROM AskSessionEvent;
