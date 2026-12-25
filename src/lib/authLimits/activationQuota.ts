/**
 * 第三道防线 · **准入级**闸（P0-25）：限制新账号的速率。一行 = 一个新账号，判据就是 `User.createdAt`
 * —— `register` 只写 `VerificationToken`，**User 行只在激活那刻建**，所以不用额外记数、也不怕「注册了不激活」。
 * `verify` 是**权威**判定点（判在建行那个事务里 ⇒ 并发不超发，P0-23 先例）；`register` 只做发信前的友好拦截。
 */

import { startOfChinaDayMs } from '@/agent/quota/periodKey';
import { HOUR_MS } from '@/lib/rateWindow';
import { readGateSettings, type GateSettings } from '@/lib/authLimits/gateSettings';
import type { PrismaClient } from '@/generated/prisma/client';

/** 只声明本模块用到的那两种能力：`user` 数名额，`setting` 读可配闸值（事务客户端也能传进来） */
export type ActivationQuotaStore = Pick<PrismaClient, 'user' | 'setting'>;

/** 判在哪一环：只影响文案（同一个满额事实，两个环节该说的话不一样） */
export type ActivationQuotaStage = 'register' | 'verify';
export type ActivationQuotaWindow = 'hour' | 'day';

export interface ActivationQuotaRejection {
  ok: false;
  status: 429;
  window: ActivationQuotaWindow;
  msg: string;
}

const QUOTA_MESSAGES: Record<ActivationQuotaStage, Record<ActivationQuotaWindow, string>> = {
  register: {
    day: '今日名额已满，请明天再试',
    hour: '注册的人有点多，请过一会儿再试',
  },
  verify: {
    day: '今日名额已满，明天重新注册即可，不必等这封邮件',
    hour: '激活的人有点多，请过一会儿再试',
  },
};

/**
 * 判名额：先看日档（滚动 60 分钟的档更松，先报更硬的那条）。两条都是**只读计数** + 后续建行，
 * 所以调用方必须把这一步放进「建行那个事务」里才是权威判定。
 */
export async function checkActivationQuota(
  params: { stage: ActivationQuotaStage; now?: number; settings?: GateSettings },
  store: ActivationQuotaStore,
): Promise<{ ok: true } | ActivationQuotaRejection> {
  const now = params.now ?? Date.now();
  const settings = params.settings ?? (await readGateSettings(store));

  const [hourly, daily] = await Promise.all([
    store.user.count({ where: { createdAt: { gte: new Date(now - HOUR_MS) }, role: { not: 'guest' } } }),
    store.user.count({ where: { createdAt: { gte: new Date(startOfChinaDayMs(now)) }, role: { not: 'guest' } } }),
  ]);

  if (daily >= settings.activationPerDay) {
    return { ok: false, status: 429, window: 'day', msg: QUOTA_MESSAGES[params.stage].day };
  }
  if (hourly >= settings.activationPerHour) {
    return { ok: false, status: 429, window: 'hour', msg: QUOTA_MESSAGES[params.stage].hour };
  }

  return { ok: true };
}
