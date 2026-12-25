-- 「看得懂时间」的读侧视图（背景与用法见 docs/topics/踩坑记录/04-数据库.md）
--
-- 【为什么用视图而不是把列改成文本】同 `AskSessionEventReadable`：Prisma 对 SQLite 的 `DateTime`
-- 只有 **INTEGER 毫秒**这一种表示，把列改成 `YYYY-MM-DD HH:mm:ss` 文本后客户端读它会
-- `Could not convert value … to a Date`（按毫秒解释则会得到 1970 年附近的怪值）—— 读侧全崩。
-- 格式化属于**读侧**：视图只存这句查询，不存数据、不占空间、与基表永远同步。
--
-- 【时区：固定东八区（+8）】这一张特意**不用** `'localtime'` —— 那是「跑查询那台机器的本地时区」，
-- 服务器上通常是 UTC，同一行在本地与线上会显示成两个不同的时刻。这里的时刻必须与全仓的**周期键**
-- （东八区，`toPeriodKey`）对齐，所以固定写 `'+8 hours'`；中国无夏令时，不存在 ±1 小时漂移。
--
-- 【列序与基表一致】照 `AskUserQuotaReservation` 的原列序（id, userId, period, tokens, expiresAt,
-- closedAt, createdAt），只有三个时间列**就地**换成人话，其余列名与位置逐字不变 ⇒ 可与基表横向对读。
-- ⚠️ `closedAt` 为 NULL 时 `datetime()` 也返回 NULL —— 那是「仍在途」的正常长相，不是渲染坏了。
--
-- 【幂等】先 DROP 再建：迁移本身只跑一次，但本地可能已手工建过同名视图。
-- 【不会被当成 drift】Prisma 6 默认不管理 view（实测 `prisma db pull --print` 不列视图）。

DROP VIEW IF EXISTS AskUserQuotaReservationReadable;

CREATE VIEW AskUserQuotaReservationReadable AS
SELECT
  id,
  userId,
  period,
  tokens,
  datetime(expiresAt / 1000, 'unixepoch', '+8 hours') AS expiresAtLocal,  -- 判废线：过线这一笔当不存在（读侧过滤）
  datetime(closedAt / 1000, 'unixepoch', '+8 hours')  AS closedAtLocal,   -- 结清时刻（结算 / 补还）；NULL = 仍在途
  datetime(createdAt / 1000, 'unixepoch', '+8 hours') AS createdAtLocal   -- 预扣时刻
FROM AskUserQuotaReservation;
