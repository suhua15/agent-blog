/**
 * 限流窗口计数（**与域无关**的公共底座：P0-25 的认证三闸 + P0-26 的每账号轮速率共用）：`upsert` 里递增，
 * 返回值就是权威计数 —— 一条语句既计数又判定。两种口径别混：`consumeRateWindow` 给「含被拒的尝试」那类
 * （请求级 / 轮速率）；`recordRateWindows` 给只计成功的类别（发信、登录失败）。窗口起点进桶键 ⇒ 无重置语句。
 */

import type { PrismaClient } from '@/generated/prisma/client';
import { runWithWriteRetry } from '@/lib/retryableWrite';

/** 只声明本模块用到的那两项能力（探针可注入替代品，手法同 `agent/tool/shared/usage.ts` 的 `ToolUsageStore`） */
export type RateWindowStore = Pick<PrismaClient, 'rateWindow' | '$transaction'>;

export const MINUTE_MS = 60 * 1000;
export const QUARTER_HOUR_MS = 15 * MINUTE_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** 清理线：早于它的窗口一律可删 —— 最长窗口是东八区自然日，48 小时足够盖住它 */
export const RATE_WINDOW_RETENTION_MS = 48 * HOUR_MS;

/** 把时刻下沉到窗口起点（`windowMs` 必须是窗口长度的整数倍；东八区自然日走 `startOfChinaDayMs`） */
export function floorToWindowMs(now: number, windowMs: number): number {
  return Math.floor(now / windowMs) * windowMs;
}

export interface RateWindowDecision {
  /** 这一枪是否拿到额度 */
  allowed: boolean;
  /** 本次**之后**窗口内的累计次数 —— 权威值来自数据库返回值，不是本地估算 */
  count: number;
  limit: number;
  /** 还要等多少秒才进下一个窗口（放行时为 0）—— 429 回话直接用 */
  retryAfterSeconds: number;
}

/**
 * 记一枪并判定（请求级用）：`upsert` 把递增与读取放进同一条语句 ⇒ 并发下两个请求不会都读到 49 再都写成 50。
 * **超额也照记**（这正是「含被拒的尝试」）—— 判定只看本次返回值，不额外读库。
 */
export async function consumeRateWindow(
  params: { bucket: string; windowStart: number; windowMs: number; limit: number; now?: number },
  store: RateWindowStore,
): Promise<RateWindowDecision> {
  const windowStart = new Date(params.windowStart);
  const row = await store.rateWindow.upsert({
    where: { bucket_windowStart: { bucket: params.bucket, windowStart } },
    create: { bucket: params.bucket, windowStart, count: 1 },
    update: { count: { increment: 1 } },
    select: { count: true },
  });

  const allowed = row.count <= params.limit;
  const now = params.now ?? Date.now();
  return {
    allowed,
    count: row.count,
    limit: params.limit,
    retryAfterSeconds: allowed
      ? 0
      : Math.max(1, Math.ceil((params.windowStart + params.windowMs - now) / 1000)),
  };
}

/**
 * 读若干个桶的当前次数（纯读，不递增）：发信前的判定与后台展示都用它。
 * 返回值以**桶键**为索引 —— 同一个桶只许出现一次（一个桶一个窗口），没记过的桶不在表里。
 */
export async function readRateWindowCounts(
  entries: Array<{ bucket: string; windowStart: number }>,
  store: RateWindowStore,
): Promise<Map<string, number>> {
  if (entries.length === 0) return new Map();

  const rows = await store.rateWindow.findMany({
    where: {
      OR: entries.map((entry) => ({
        bucket: entry.bucket,
        windowStart: new Date(entry.windowStart),
      })),
    },
    select: { bucket: true, count: true },
  });

  return new Map(rows.map((row) => [row.bucket, row.count]));
}

/** 补记若干枪（一个事务写下去）：只给**真做成了**的那一次（信发出去了 / 密码确实错了） */
export async function recordRateWindows(
  entries: Array<{ bucket: string; windowStart: number }>,
  store: RateWindowStore,
): Promise<void> {
  if (entries.length === 0) return;

  await runWithWriteRetry('rateWindow.record', () =>
    store.$transaction(
      entries.map((entry) => {
        const windowStart = new Date(entry.windowStart);
        return store.rateWindow.upsert({
          where: { bucket_windowStart: { bucket: entry.bucket, windowStart } },
          create: { bucket: entry.bucket, windowStart, count: 1 },
          update: { count: { increment: 1 } },
        });
      }),
    ),
  );
}

/**
 * 清理过期窗口行（惰性，无 cron）：挂在**真发信**那三条路与**开轮提交之后** —— 谁写得多谁顺手清（P0-25 / P0-26）。
 * 走 `windowStart` 索引，删的是「早就结束了的窗口」，不碰当天任何桶。
 */
export async function sweepRateWindows(
  store: RateWindowStore,
  now: number = Date.now(),
): Promise<number> {
  const result = await store.rateWindow.deleteMany({
    where: { windowStart: { lt: new Date(now - RATE_WINDOW_RETENTION_MS) } },
  });
  return result.count;
}
