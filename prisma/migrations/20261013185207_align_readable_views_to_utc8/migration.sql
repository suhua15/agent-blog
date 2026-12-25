-- 两张读侧视图统一到**东八区**口径（背景与用法见 docs/topics/踩坑记录/04-数据库.md）
--
-- 【为什么要改时区】`'localtime'` 取的是**跑查询那台机器**的时区：本机（Asia/Shanghai）看着没错，服务器上通常是
-- UTC ⇒ 同一条事件在两处会渲染成差 8 小时的两个时刻，而全仓的时刻口径（周期键 `toPeriodKey`、审计面板
-- `formatDateTimeSeconds`）都是东八区。固定 `'+8 hours'` 与之对齐；中国无夏令时 ⇒ 不存在 ±1 小时漂移。
--
-- 【为什么顺手改列名】`timeLocal` / `createdAtLocal` 这类名字在「固定 +8」之后会变成**假承诺**（服务器上它
-- 不是本地时区）。读侧视图是排查工具、没有代码消费方，所以趁早改名成 `*Utc8`（`Utc8` 无歧义；
-- 缩写 `CST` 在中美之间是重名的）。两张视图的列序与其余列名逐字不变 ⇒ 排查时仍可与基表横向对读。
--
-- 【这是一次重定义】先 DROP 再建：迁移本身只跑一次，但本地可能已手工建过同名视图（幂等，重复应用无害）。
-- 【不会被当成 drift】Prisma 6 默认不管理 view（实测 `prisma db pull --print` 不列视图）。

DROP VIEW IF EXISTS AskSessionEventReadable;
DROP VIEW IF EXISTS AskUserQuotaReservationReadable;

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

CREATE VIEW AskUserQuotaReservationReadable AS
SELECT
  id,
  userId,
  period,
  tokens,
  datetime(expiresAt / 1000, 'unixepoch', '+8 hours') AS expiresAtUtc8, -- 判废线：过线这一笔当不存在（读侧过滤）
  datetime(closedAt / 1000, 'unixepoch', '+8 hours')  AS closedAtUtc8,  -- 结清时刻（结算 / 补还）；NULL = 仍在途
  datetime(createdAt / 1000, 'unixepoch', '+8 hours') AS createdAtUtc8  -- 预扣时刻
FROM AskUserQuotaReservation;
