import { prisma } from '@/lib/prisma';
import type { AskUserQuota, Prisma } from '@/generated/prisma/client';
import { MIN_USABLE_OUTPUT_TOKENS } from '@/agent/quota/budget';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import { TURN_LIVENESS_TIMEOUT_MS } from '@/agent/upstream/requestWallClock';
import { runWithWriteRetry } from '@/lib/retryableWrite';

/**
 * 清扫的保留期：过期（或被结清）的持有行再多留一天才删。
 * 判废是读侧过滤（过期行本来就当不存在），留着只为事后答得出「那一刻谁持有多少」—— 超发与假 429 的唯一原始证据。
 */
const RESERVATION_SWEEP_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * 额度信息（三个口径必须分清，名字自带语义，不要混用）
 *
 * - `limitTokens`   **本周期**额度快照（行内数据，不随全局配置变化）
 * - `remainingTokens` **台账余量** = limitTokens − usedFreeTokens —— 用户可见的「余量」，
 *                    也是 `isExhausted` 的判定依据。**它不扣除在途持有**。
 * - `availableTokens` **真实可用额度** = limitTokens − usedFreeTokens − Σ(未结清且未过期的持有)
 *                    —— 准入判定必须用这个，否则并发请求会花同一份额度（TOCTOU 超发）。
 */
export interface UserQuotaInfo {
  limitTokens: number;
  usedTokens: number;
  /** 台账余量 = limitTokens − usedFreeTokens（不含在途持有） */
  remainingTokens: number;
  /** 在途持有：逐笔持有里**未结清且未过期**的那些之和（判废在读取时就做掉了） */
  reservedTokens: number;
  /** 真实可用额度 = limitTokens − usedFreeTokens − reservedTokens */
  availableTokens: number;
  /** 台账是否耗尽（只看 remainingTokens 与 exhaustedAt，不受在途持有影响） */
  isExhausted: boolean;
}

/**
 * 并发闸（P0-23）：**每账号**同时在飞的轮数上限。
 * 它是**滥用触发线**、不是限速 —— 正常手速撞不上 3 条同时在飞（多标签同时提问会撞到，等上一轮即可）。
 */
export const USER_CONCURRENCY_LIMIT = 3;

/**
 * 并发闸（P0-23）：**全站**同时在飞的上限。
 * 它是**防雪崩天花板**、不是限速 —— 单机 SQLite 下正常到不了（上游连接与客户端两侧先顶住），
 * 作用是「异常时响一下」。
 */
export const GLOBAL_CONCURRENCY_LIMIT = 1000;

/**
 * 准入预扣（`reserveTurnBudgetInTransaction`）的结果
 */
export interface ReservationResult extends TurnBudget {
  /**
   * 本次登记的那一笔持有的主键；`allowed` 为 false 时为 null（什么都没登记）。
   * 预扣成功 ⇒ **必到释放**（§M8 措施 6 改写后的不变量）：**提交**才算预扣成功，提交 ⇒ 必到结算事务结清；
   * 到不了收尾的只剩「结算两次都没提交」那一条，按同一个 id 补还 —— 它就是「这一笔」的身份。
   */
  reservationId: string | null;
  /** 开轮时的在途持有量；后续步骤更新同一行，不重写本字段 */
  reservationTokens: number;
  /** 准入判定时的真实可用额度（已减去在途持有） */
  availableTokens: number;
  /** 准入判定时的台账余量（不含在途持有），用于前端额度提示 */
  remainingTokens: number;
}

/**
 * 单轮预扣规划结果
 */
export interface TurnBudget {
  /** 是否允许本轮提问 */
  allowed: boolean;
  /**
   * 拒绝原因（allowed 为 false 时存在）
   * - `quota_exhausted` 台账真的没额度了
   * - `reservation_in_flight` 台账还有额度，但被**在途持有**占住了（并发请求 / 上一轮未结算）
   * - `insufficient_for_request` 可用额度不够本轮的最小可用输出
   * - `user_concurrency` 这一位**同时在飞**的轮数撞上 `USER_CONCURRENCY_LIMIT`（额度够，单纯是并发）
   * - `global_busy` 全站同时在飞的轮数撞上 `GLOBAL_CONCURRENCY_LIMIT`（站点整体拥挤）
   */
  reason?:
    'quota_exhausted' | 'reservation_in_flight' | 'insufficient_for_request' | 'user_concurrency' | 'global_busy';
  /** 本轮输入的预扣上界（字符数代理，`measureTurnInput(...).reservationChars`；不是 token） */
  inputReservationChars: number;
  /** 扣掉输入后可负担的输出 token 数 */
  allocatableOutput: number;
  /** 实际传给上游的 max_tokens（allowed 为 false 时为 0） */
  maxOutputTokens: number;
}

/**
 * 单轮预扣规划（纯函数，无副作用）：输入预扣上界 + 输出上限 ≤ 可用额度，从源头杜绝透支。
 * 输出上限 = min(产品上限 `defaultMaxOutput`, 可用额度 − 输入预扣上界)，低于 128 直接拒绝 ——
 * 这是刻意的**浮动**：额度将尽时给更短的答案，而不是把人挡在门外。
 * ⚠️ 入参是**可用额度**（已减去在途持有），不是台账余量 —— P0-9 之前传的是后者，并发下会超发。
 */
export function planTurnBudget(params: {
  /** 可用额度 = limitTokens − usedFreeTokens − Σ(未结清且未过期的持有) */
  availableTokens: number;
  inputReservationChars: number;
  /** 输出上限的**顶**：配置项 `answerMaxOutputTokens`（缺省 `ANSWER_MAX_OUTPUT_TOKENS = 8,192`），由 preflight 传入 */
  defaultMaxOutput: number;
}): TurnBudget {
  const { availableTokens, inputReservationChars, defaultMaxOutput } = params;
  const allocatableOutput = availableTokens - inputReservationChars;

  if (availableTokens <= 0) {
    return {
      allowed: false,
      reason: 'quota_exhausted',
      inputReservationChars,
      allocatableOutput,
      maxOutputTokens: 0,
    };
  }

  // 地板：宁可明确拒绝，也不要生成半句话
  if (allocatableOutput < MIN_USABLE_OUTPUT_TOKENS) {
    return {
      allowed: false,
      reason: 'insufficient_for_request',
      inputReservationChars,
      allocatableOutput,
      maxOutputTokens: 0,
    };
  }

  return {
    allowed: true,
    inputReservationChars,
    allocatableOutput,
    maxOutputTokens: Math.min(defaultMaxOutput, allocatableOutput),
  };
}

/** 逐步更新持有的纯规划结果：目标持有 */
export type StepReservationPlan =
  | { allowed: true; maxOutputTokens: number; targetHoldTokens: number }
  | { allowed: false; reason: 'quota_exhausted' | 'turn_budget_exhausted' };

/**
 * 规划「本步调用」的目标持有：`inputUpper + maxOutput`。
 * 调用方用 `max(当前剩余, 目标持有)` 更新持有。
 */
export function planStepReservation(params: {
  availableTokens: number;
  existingHoldTokens: number;
  inputReservationChars: number;
  sessionRoomTokens: number;
  defaultMaxOutput: number;
}): StepReservationPlan {
  const quotaRoom = params.availableTokens + params.existingHoldTokens - params.inputReservationChars;
  if (quotaRoom < MIN_USABLE_OUTPUT_TOKENS) {
    return { allowed: false, reason: 'quota_exhausted' };
  }
  if (params.sessionRoomTokens < MIN_USABLE_OUTPUT_TOKENS) {
    return { allowed: false, reason: 'turn_budget_exhausted' };
  }
  const maxOutputTokens = Math.max(1, Math.min(params.defaultMaxOutput, quotaRoom, params.sessionRoomTokens));
  const targetHoldTokens = params.inputReservationChars + maxOutputTokens;
  return {
    allowed: true,
    maxOutputTokens,
    targetHoldTokens,
  };
}

/**
 * 数据库操作客户端联合类型（支持单例及事务客户端）
 */
export type DbClient = Prisma.TransactionClient | typeof prisma;

/**
 * 读取（不存在则原子创建）用户在**这个周期**的额度行。
 *
 * ★ `limitTokens` 是**快照**语义：本行首次落账时写入，此后绝不覆盖 —— 否则站长调小额度
 *   会让本期已用量高的用户瞬间变成「额度耗尽」。
 * ★ 惰性重置就落在这里：`period` 是 `(userId, period)` 复合唯一键的一半 —— 键一变 upsert
 *   就建出新行（新行按当时的配置取快照），键没变就复用同一行。
 */
async function readQuotaRow(
  userId: string,
  period: string,
  client: DbClient,
  limitTokens: number,
): Promise<AskUserQuota> {
  return client.askUserQuota.upsert({
    where: { userId_period: { userId, period } },
    update: {},
    create: {
      userId,
      period,
      usedFreeTokens: 0,
      limitTokens,
    },
  });
}

/**
 * 在途持有合计：**未结清且未过期**的那些之和。判废就是这里那句 `expiresAt > now` —— 纯读、不可能失败，
 * 于是「回收晚了一步」再也不能把用户挡在门外（P0-20 之前，陈旧回收的时机就是正确性的一部分）。
 */
async function sumLiveReservations(
  client: DbClient,
  userId: string,
  period: string,
  options?: { now?: Date; exceptId?: string },
): Promise<number> {
  const now = options?.now ?? new Date();
  const live = await client.askUserQuotaReservation.aggregate({
    where: {
      userId,
      period,
      closedAt: null,
      expiresAt: { gt: now },
      ...(options?.exceptId ? { id: { not: options.exceptId } } : {}),
    },
    _sum: { tokens: true },
  });
  return live._sum.tokens ?? 0;
}

/** 在途持有的**笔数**（判废口径与 `sumLiveReservations` 逐字一致：未结清且未过期）—— 并发闸用它 */
async function countLiveReservations(client: DbClient, userId?: string): Promise<number> {
  return client.askUserQuotaReservation.count({
    where: { ...(userId ? { userId } : {}), closedAt: null, expiresAt: { gt: new Date() } },
  });
}

function toQuotaInfo(row: AskUserQuota, reservedTokens: number): UserQuotaInfo {
  // 周期剩余token = 期额度 - 已用免费额度
  const remainingTokens = Math.max(0, row.limitTokens - row.usedFreeTokens);
  // 可用额度 = 周期剩余token - 在途持有合计
  const availableTokens = Math.max(0, remainingTokens - reservedTokens);
  return {
    limitTokens: row.limitTokens,
    usedTokens: row.usedFreeTokens,
    remainingTokens,
    reservedTokens,
    availableTokens,
    isExhausted: Boolean(row.exhaustedAt) || remainingTokens <= 0,
  };
}

/**
 * 获取或原子初始化用户在**指定周期**的免费额度信息。
 * 额度取自行内快照 `limitTokens`；`period` 与配置都由调用方**传入**（本层不读库、不看时钟）。
 */
export async function getUserQuota(
  userId: string,
  period: string,
  config: FreeBudgetConfig,
  client: DbClient = prisma,
): Promise<UserQuotaInfo> {
  const row = await readQuotaRow(userId, period, client, config.chargedTokensPerPeriod);
  const reservedTokens = await sumLiveReservations(client, userId, period);
  return toQuotaInfo(row, reservedTokens);
}

/**
 * 准入预扣（**在调用方的事务里**）：读可用额度 → 规划首步预算 → 把「首步最大可能花费」插成一行持有。
 * 后续步骤由 `supplementReservation` 补差额（同一行）。
 * ★ 「求和 → 插入」必须同事务（开头那句 `readQuotaRow` 已拿到写锁）：求和**不许**挪到事务外，那会退化成
 *   「先查后写」⇒ 超发。拒绝时一个字都不写（调用方整笔回滚；`exhaustedAt` 由 `markQuotaExhaustedQuietly` 在事务外补）。
 *
 * @param db 调用方的事务客户端（与建行 / 开轮批同一笔事务）
 * @param params.userId 用户 ID
 * @param params.period 本轮所属周期键（**请求发起时刻**算出的那一份，全程同值）
 * @param params.inputReservationChars 本轮输入的预扣上界（字符数代理，`measureTurnInput(...).reservationChars`）
 * @param params.defaultMaxOutput 输出上限的顶 = 配置项 `answerMaxOutputTokens`（缺省 `ANSWER_MAX_OUTPUT_TOKENS = 8,192`）
 * @param params.config 本请求的配置（进门读一次的那份 —— 本函数**不再自己读库**）
 */
export async function reserveTurnBudgetInTransaction(
  db: DbClient,
  params: {
    userId: string;
    period: string;
    inputReservationChars: number;
    defaultMaxOutput: number;
    config: FreeBudgetConfig;
  },
): Promise<ReservationResult> {
  const { userId, period, inputReservationChars, defaultMaxOutput, config } = params;

  const row = await readQuotaRow(userId, period, db, config.chargedTokensPerPeriod);
  // 求和读的是「这一行额度 + 本用户本周期未结清未过期的持有」——写锁已在本事务手里，见函数头那条 ★
  const quota = toQuotaInfo(row, await sumLiveReservations(db, userId, period));

  const budget = planTurnBudget({
    availableTokens: quota.availableTokens,
    inputReservationChars,
    defaultMaxOutput,
  });

  if (!budget.allowed) {
    // ★ 只有【台账】真的耗尽才算「耗尽」，前端也只对那一种调 markExhausted()：「被在途持有挡住」绝不锁
    //   （它不会自动清除，误锁得等管理员手清）。⚠️ 但「被持有挡住」有两条路，其中「买不起 128 输出」那条
    //   会并进 quota_exhausted。
    // 区分「台账耗尽」与「被在途持有挡住」：后者若复用 `quota_exhausted`，前端会调 markExhausted()
    // 把一个还有额度的用户永久置为「已用尽」——那是在撒谎。
    const reason =
      budget.reason === 'quota_exhausted' && quota.remainingTokens > 0
        ? ('reservation_in_flight' as const)
        : budget.reason;

    return {
      ...budget,
      reason,
      reservationId: null,
      reservationTokens: 0,
      availableTokens: quota.availableTokens,
      remainingTokens: quota.remainingTokens,
    };
  }

  // 并发闸（P0-23）：数「同时在飞几笔」。**排在额度判定之后**是刻意的 —— 额度是终态（这一期没了）、
  // 并发是瞬态（等一轮就过去了），先报终态更可行动。count 与 insert 在**同一个事务**里：
  // 两家同时读到 2 想各插一笔时，后写的会撞锁（外层换新事务重来），不会双放行。
  const liveByUser = await countLiveReservations(db, userId);
  const liveTotal = await countLiveReservations(db);
  const concurrencyReason =
    liveByUser >= USER_CONCURRENCY_LIMIT
      ? ('user_concurrency' as const)
      : liveTotal >= GLOBAL_CONCURRENCY_LIMIT
        ? ('global_busy' as const)
        : null;

  if (concurrencyReason) {
    console.warn('[Ask Concurrency Blocked]', {
      userId,
      reason: concurrencyReason,
      liveByUser,
      liveTotal,
      limits: { user: USER_CONCURRENCY_LIMIT, global: GLOBAL_CONCURRENCY_LIMIT },
    });
    return {
      ...budget,
      allowed: false,
      reason: concurrencyReason,
      maxOutputTokens: 0,
      reservationId: null,
      reservationTokens: 0,
      availableTokens: quota.availableTokens,
      remainingTokens: quota.remainingTokens,
    };
  }

  // 持有量 = 输入预扣上界 + 输出上界。两者都是上界，所以持有必然够花。
  const reservationTokens = inputReservationChars + budget.maxOutputTokens;
  // 逐笔登记：这一行就是「这笔持有」的身份 —— 结算按 id 结清，判废看 `expiresAt`（判废线由墙钟上界派生）
  const created = await db.askUserQuotaReservation.create({
    data: {
      userId,
      period,
      tokens: reservationTokens,
      expiresAt: new Date(Date.now() + TURN_LIVENESS_TIMEOUT_MS),
    },
    select: { id: true },
  });

  return {
    ...budget,
    reservationId: created.id,
    reservationTokens,
    availableTokens: quota.availableTokens,
    remainingTokens: quota.remainingTokens,
  };
}

/**
 * 本轮额度预扣的**凭据**（开轮事务产出 → 收尾结清）
 *
 * `reservationId` / `period` 从准入结果原样透传，中途不得重算；预扣量是开轮初始值，
 * 后续步骤会更新同一行 —— 收尾与结算只认 id。
 */
export interface TurnReservation {
  /** 这笔持有在 `AskUserQuotaReservation` 里的主键：收尾与补还都按它结清（按值条件写，碰不到别人的持有） */
  reservationId: string;
  /** 开轮时的初始预扣量；后续步骤会更新同一行，本字段不随之更新 */
  reservationTokens: number;
  /** 开轮时的输入字符上界（初始值；每步更新用当步算出的值） */
  inputReservationChars: number;
  /**
   * 这笔持有挂在**哪个周期行**上（`(userId, period)` 复合键的一半）
   *
   * 与两个金额同等要紧：**扣减**要落在同一行 —— 跨周期边界的那次请求按**发起时刻**的键全程结算，
   * 否则扣减会记到新周期那行上（旧行那笔持有则自己过期）。
   */
  period: string;
}

/** 逐步更新持有的参数：本步输入上界、会话剩余空间、输出顶 */
export interface SupplementReservationParams {
  userId: string;
  period: string;
  reservationId: string;
  /** 本步装配输入的字符数上界（`measureTurnInput(...).reservationChars`） */
  inputReservationChars: number;
  /** 单会话上下文剩余空间（200K 预算 − 本步典型上下文） */
  sessionRoomTokens: number;
  /** 输出上限的顶（配置项 `answerMaxOutputTokens`） */
  defaultMaxOutput: number;
  config: FreeBudgetConfig;
}

/** 逐步更新持有的结果：允许时给出本步 max_tokens；`closed` = 这一轮已经结清 */
export type SupplementReservationResult =
  { ok: true; maxOutputTokens: number } | { ok: false; reason: 'quota_exhausted' | 'turn_budget_exhausted' | 'closed' };

/**
 * 每次模型调用前把本轮持有更新为 `max(当前剩余, 目标持有)`。
 * 只增不减；持有行过期时重建并续 TTL；额度不足或已结清时返回 false。
 */
export async function supplementReservation(params: SupplementReservationParams): Promise<SupplementReservationResult> {
  return runWithWriteRetry('supplementReservation', () =>
    prisma.$transaction((tx) => supplementReservationInTransaction(tx, params)),
  );
}

async function supplementReservationInTransaction(
  db: DbClient,
  params: SupplementReservationParams,
): Promise<SupplementReservationResult> {
  const quotaRow = await readQuotaRow(params.userId, params.period, db, params.config.chargedTokensPerPeriod);
  const reservation = await db.askUserQuotaReservation.findUnique({
    where: { id: params.reservationId },
    select: { tokens: true, expiresAt: true, closedAt: true },
  });
  if (!reservation || reservation.closedAt !== null) {
    return { ok: false, reason: 'closed' };
  }

  const now = new Date();
  const isLive = reservation.expiresAt.getTime() > now.getTime();
  const existingHoldTokens = isLive ? reservation.tokens : 0;
  // 当前这一笔单独加回：`availableTokens` 是「扣掉所有持有」的口径，capacity 要算本轮的
  const reservedOthers = await sumLiveReservations(db, params.userId, params.period, {
    now,
    exceptId: params.reservationId,
  });
  const remainingTokens = Math.max(0, quotaRow.limitTokens - quotaRow.usedFreeTokens);
  const availableTokens = Math.max(0, remainingTokens - reservedOthers - existingHoldTokens);

  const plan = planStepReservation({
    availableTokens,
    existingHoldTokens,
    inputReservationChars: params.inputReservationChars,
    sessionRoomTokens: params.sessionRoomTokens,
    defaultMaxOutput: params.defaultMaxOutput,
  });
  if (!plan.allowed) return { ok: false, reason: plan.reason };

  if (plan.targetHoldTokens > existingHoldTokens) {
    await db.askUserQuotaReservation.update({
      where: { id: params.reservationId },
      data: {
        tokens: plan.targetHoldTokens,
        expiresAt: new Date(now.getTime() + TURN_LIVENESS_TIMEOUT_MS),
      },
    });
  }

  return { ok: true, maxOutputTokens: plan.maxOutputTokens };
}

/**
 * **一步结算**：把这一步的实收从本轮持有里就地减掉（本列语义由此改成「**剩余**预扣」）
 *
 * 与逐步更新持有配对：每步结算减实收，下一步调用前再抬到该步目标。
 * `MAX(0, …)` 兜住「实收超过持有」—— 减成负数会让求和把额度**加**回来。
 */
export async function settleReservationStep(
  client: DbClient,
  reservationId: string,
  billedTokens: number,
): Promise<void> {
  if (billedTokens <= 0) return;
  await client.$executeRaw`
    UPDATE "AskUserQuotaReservation"
       SET "tokens" = MAX(0, "tokens" - ${billedTokens})
     WHERE "id" = ${reservationId}`;
}

/**
 * 台账真的耗尽时把标记写上额度行（**尽力而为、永不抛**）
 *
 * ⚠️ 为什么不留在预扣里写：拒绝要能**整笔回滚**（连刚抢的会话闸一起），而它是账本自己的状态、与本轮无关；
 * 漏写也不让判据失真（`isExhausted` 另有一条派生路径：`remainingTokens <= 0`），只是让它早点亮。
 */
export async function markQuotaExhaustedQuietly(
  userId: string,
  period: string,
  reason: TurnBudget['reason'],
): Promise<void> {
  // 只有「台账真的耗尽」才锁：被在途持有挡住绝不能锁（它不会自动清除，误锁得等管理员手清）
  if (reason !== 'quota_exhausted') return;
  try {
    await prisma.askUserQuota.updateMany({
      where: { userId, period, exhaustedAt: null },
      data: { exhaustedAt: new Date() },
    });
  } catch (error) {
    console.warn('[Ask Quota Exhausted Mark Failed]', { userId, period, error });
  }
}

/**
 * 结清一笔在途持有（结算时调用，必须与扣费同一事务）。
 * 按 id 条件写 `closedAt`；结清的是**预扣全额**，不是「预扣 − 实扣」的差额。
 * 旧实现的聚合数与回收时机见 `免费路径/03-已实施项设计稿.md` §P0-9。
 */
export async function releaseTurnReservation(client: DbClient, reservationId: string): Promise<void> {
  try {
    const closed = await client.askUserQuotaReservation.updateMany({
      where: { id: reservationId, closedAt: null },
      data: { closedAt: new Date() },
    });

    // 条件写命中 0 行 = 这一笔**没结到**：正常路径不可能走到这里（预扣刚建、结算就在几秒后）⇒ 两条释放路结了
    // 同一笔账，或这一轮活得比判废线还久一天。账上无害，但它是「谁在重复结账」的唯一信号
    //（旧实现的 Underflow 就在这个位置）。
    if (closed.count === 0) {
      console.warn('[Ask Reservation Close Failed]', {
        reservationId,
        reason: 'no-match',
        hint: '条件写命中 0 行：已经结清过、或过期后被清扫 —— 说明有两条路在结同一笔账，或这一轮活得比 TTL 还久',
      });
    }
  } catch (error) {
    // DB 层没写进去（撞锁 / 连接断）：调用方只会看到「结算事务失败」，分不清是哪一句 ——
    // 而没结清的那笔会一直算在在途里。⚠️ 原样重抛：重试判据读的是这个错误对象，换成新的它就失明了。
    console.warn('[Ask Reservation Close Failed]', {
      reservationId,
      reason: 'write-error',
      hint: '这一笔没结清 ⇒ 继续占着可用额度，直到判废线（225s）过后读侧不再计入',
      error,
    });
    throw error;
  }
}

/**
 * 尽力释放的**出口**（只进日志）：只剩「答完了但结算没提交」这一支
 *
 * ⚠️ M8 合一后 `'turn-opening-failed'` 这个出口**不存在了**：开轮事务失败 = 整笔回滚 = 零状态
 *（连预扣那行都没了），那时**禁止**调用释放 —— 去还一笔从未登记的持有只会造出假的「谁在重复结账」。
 */
export type ReservationReleaseExit = 'settlement-failed';

/**
 * **尽力**结清：给「本轮已经到不了收尾」的出口用。**永不抛**（失败只 warn），免得盖掉调用方那个原始错误。
 * 按 id 条件写的，所以重复调用无害；真漏掉的兜底是判废线（下一条访问直接不再计入可用额度）。
 */
export async function releaseTurnReservationQuietly(params: {
  reservationId: string;
  userId: string;
  period: string;
  exit: ReservationReleaseExit;
}): Promise<void> {
  try {
    await releaseTurnReservation(prisma, params.reservationId);
  } catch (error) {
    console.warn('[Ask Reservation Release Failed]', {
      ...params,
      hint: '本轮到不了收尾又没结清：这一笔要到判废线才从可用额度里消失（期间可能吃到假的 reservation_in_flight）',
      error,
    });
  }
}

/**
 * 清扫陈旧的持有行（**可选整理** —— 正确性不依赖它）：删掉「过期超过保留期」的行。过期行在准入与读额度时
 * **本来就被过滤**（判废是纯读），所以只做两件与正确性无关的事：清脏行、缩表；且**永不抛**（失败只 warn）。
 * ⚠️ 它是**写** ⇒ 只能排在开轮事务**提交之后**（§M8 措施 5）：排进判定序列就给「拒绝时零写入」长出例外条款。
 */
export async function sweepStaleReservations(userId: string, client: DbClient = prisma): Promise<void> {
  const cutoff = new Date(Date.now() - RESERVATION_SWEEP_RETENTION_MS);
  try {
    // 只按 userId 扫、不带 period：换周期后旧周期那些行再也不会有请求去扫，带上当前 period 就永远留在表里
    await client.askUserQuotaReservation.deleteMany({ where: { userId, expiresAt: { lt: cutoff } } });
  } catch (error) {
    console.warn('[Ask Reservation Sweep Failed]', {
      userId,
      hint: '清扫只是整理：过期持有已被读侧过滤，失败不影响准入与读额度',
      error,
    });
  }
}

/**
 * 原子扣减免费额度（**本周期那一行**）：请求完成后以实际消耗原子累加，累计达到或超过行内快照则锁定免费通道。
 * ⚠️ 返回值**不含**在途持有口径（`reservedTokens` / `availableTokens`）：那要另跑一次求和，而结算侧只需要台账余量。
 */
export async function deductFreeQuota(
  client: DbClient,
  userId: string,
  period: string,
  tokens: number,
): Promise<Omit<UserQuotaInfo, 'reservedTokens' | 'availableTokens'>> {
  const updated = await client.askUserQuota.update({
    where: { userId_period: { userId, period } },
    data: {
      usedFreeTokens: { increment: tokens },
    },
  });

  // ★ 限额取自行内快照 —— 已删除原先每次结算都读一次 Setting 的开销
  const limitTokens = updated.limitTokens;
  const isExhausted = updated.usedFreeTokens >= limitTokens;

  if (isExhausted && !updated.exhaustedAt) {
    await client.askUserQuota.update({
      where: { userId_period: { userId, period } },
      data: {
        exhaustedAt: new Date(),
      },
    });
  }

  return {
    limitTokens,
    usedTokens: updated.usedFreeTokens,
    remainingTokens: Math.max(0, limitTokens - updated.usedFreeTokens),
    isExhausted: isExhausted || Boolean(updated.exhaustedAt),
  };
}
