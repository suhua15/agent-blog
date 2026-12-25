-- 读侧视图 `AskSessionEventReadable` 换列序：`timeUtc8` 提到 `seq` 前，`turn` / `step` 提到 `seq` 与 `type` 之间
--
-- 只换列序：列名、取值、时区口径（固定东八区）与 20261101170000_surface_op_json 里的定义完全一致。
-- 视图不存数据，DROP / CREATE 只改解释器里的那条 SELECT，不触碰基表。

DROP VIEW IF EXISTS AskSessionEventReadable;

CREATE VIEW AskSessionEventReadable AS
SELECT
  id,
  sessionId,
  datetime(time / 1000, 'unixepoch', '+8 hours')      AS timeUtc8,      -- 事件**发生**时刻（东八区）
  seq,
  turn,
  step,
  type,
  data,
  surfaceOp,
  sourceEventSeqs,
  ignorable,
  datetime(createdAt / 1000, 'unixepoch', '+8 hours') AS createdUtc8    -- 服务端**收到**该行的时刻（东八区）
FROM AskSessionEvent;
