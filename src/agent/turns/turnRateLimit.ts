/**
 * 每账号的**轮速率闸**（P0-26）：一条桶 = 一个账号在一分钟内打了几轮。与 P0-23 的并发闸是两个轴 ——
 * 一个挡「同时」（在飞 ≤3），一个挡「累计速率」（≤ limit/分钟）；计数复用 `RateWindow`，与 P0-25 同一张表。
 * 口径含被拒的尝试（否则被拒后继续打不积累）；固定分钟窗口 ⇒ 边界突发最多 2×limit。
 */

import { prisma } from '@/lib/prisma';
import {
  consumeRateWindow,
  floorToWindowMs,
  MINUTE_MS,
  recordRateWindows,
  sweepRateWindows,
  type RateWindowStore,
} from '@/lib/rateWindow';

/** 每账号的桶（冒号后是 userId，**不是**外键） */
export const TURN_RATE_BUCKET_PREFIX = 'ask-turn:';

/** 全站桶：只给后台那张卡看「这一分钟全站打了几轮」，**不参与判定**（全站轴由并发闸与额度盖住） */
export const TURN_RATE_ALL_BUCKET = 'ask-turn-all';

export function turnRateBucket(userId: string): string {
  return `${TURN_RATE_BUCKET_PREFIX}${userId}`;
}

export interface TurnRateDecision {
  /** 本轮是否放行 */
  allowed: boolean;
  /** 本次**之后**本分钟的轮数（含被拒的尝试） */
  count: number;
  limit: number;
  /** 到下一个整分钟还有几秒 —— 429 回话与 `Retry-After` 直接用 */
  retryAfterSeconds: number;
}

/**
 * 记一轮并判定（顺带补一枪全站桶给后台看）。
 * 判据是**本次之后**的计数：`count <= limit` 放行 —— 与请求级闸同一语义（超额也照记，见 `consumeRateWindow`）。
 */
export async function consumeTurnRateLimit(
  params: { userId: string; limit: number; now?: number },
  store: RateWindowStore = prisma,
): Promise<TurnRateDecision> {
  const now = params.now ?? Date.now();
  const windowStart = floorToWindowMs(now, MINUTE_MS);

  const decision = await consumeRateWindow(
    {
      bucket: turnRateBucket(params.userId),
      windowStart,
      windowMs: MINUTE_MS,
      limit: params.limit,
      now,
    },
    store,
  );

  // 全站那一枪在判定之后补（被拒的也算），它只是展示口径
  await recordRateWindows([{ bucket: TURN_RATE_ALL_BUCKET, windowStart }], store);

  return {
    allowed: decision.allowed,
    count: decision.count,
    limit: decision.limit,
    retryAfterSeconds: decision.retryAfterSeconds,
  };
}

/**
 * 开轮提交之后顺手清过期窗口行（`void` + 吞错：整理失败绝不该影响这一轮）。
 * 挂在这里的理由与 `sendGates` 一样 —— **谁写得多谁顺手清**，于是仍然零 cron。
 */
export function sweepTurnRateWindowsQuietly(now: number): void {
  void sweepRateWindows(prisma, now).catch(() => undefined);
}
