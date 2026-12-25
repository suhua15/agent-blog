import { prisma } from '@/lib/prisma';
import { FREE_BUDGET_DEFAULTS } from '@/agent/quota/budget';
import type { BudgetDbClient } from '@/agent/quota/budgetSettings';

/**
 * 游客额度配置（与登录用户分开的两份上限）：周期额度挂在游客自己的 `AskUserQuota` 行上，
 * 日预算是全站游客合计。改 `Setting` 只影响之后新建的游客额度行（行内快照）。
 */
export interface GuestBudgetConfig {
  /** 单个游客每周期（沿用登录用户的周期长度）的实收 token 上限 */
  tokensPerPeriod: number;
  /** 全站所有游客每天的实收 token 上限 */
  dailyTokens: number;
}

const SETTING_KEYS = {
  tokensPerPeriod: 'ask.guestTokensPerPeriod',
  dailyTokens: 'ask.guestDailyTokens',
} as const;

function parsePositiveInteger(raw: string | null | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export async function readGuestBudgetConfig(client: BudgetDbClient = prisma): Promise<GuestBudgetConfig> {
  const rows = await client.setting.findMany({
    where: { key: { in: Object.values(SETTING_KEYS) } },
    select: { key: true, value: true },
  });
  const valueByKey = new Map(rows.map((row) => [row.key, row.value]));
  return {
    tokensPerPeriod: parsePositiveInteger(
      valueByKey.get(SETTING_KEYS.tokensPerPeriod),
      FREE_BUDGET_DEFAULTS.guestTokensPerPeriod,
    ),
    dailyTokens: parsePositiveInteger(
      valueByKey.get(SETTING_KEYS.dailyTokens),
      FREE_BUDGET_DEFAULTS.guestDailyTokens,
    ),
  };
}
