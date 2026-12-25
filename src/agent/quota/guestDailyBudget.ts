import { prisma } from '@/lib/prisma';
import type { BudgetDbClient } from '@/agent/quota/budgetSettings';

/**
 * 全站游客日用量计数：一行 = 一个东八区自然日。开轮前判是否到顶，结算时原子自增实收 token。
 * 判定与自增不在同一事务，并发下最多超发「一轮实收」—— 它只做熔断，不参与任何人的额度结算。
 */

const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 东八区自然日键：'YYYY-MM-DD' */
export function guestDayKey(nowMs: number): string {
  return new Date(nowMs + CHINA_OFFSET_MS).toISOString().slice(0, 10);
}

/** 上一天的自然日键：后台「今日已用」跨零点时顺手读它 */
export function previousGuestDayKey(nowMs: number): string {
  return new Date(nowMs + CHINA_OFFSET_MS - DAY_MS).toISOString().slice(0, 10);
}

/** 当日已结算的游客 token 合计（没有行 = 0） */
export async function readGuestDailyUsedTokens(day: string, client: BudgetDbClient = prisma): Promise<number> {
  const row = await client.askGuestDailyUsage.findUnique({ where: { day }, select: { usedTokens: true } });
  return row?.usedTokens ?? 0;
}

/** 把一步的实收累加进当日计数：与额度结算同一笔事务 */
export async function addGuestDailyTokens(
  client: BudgetDbClient,
  day: string,
  tokens: number,
): Promise<void> {
  if (tokens <= 0) return;
  await client.askGuestDailyUsage.upsert({
    where: { day },
    create: { day, usedTokens: tokens },
    update: { usedTokens: { increment: tokens } },
  });
}
