/**
 * 第二道防线 · **发信级**闸（P0-25）：保护邮件通道（域名声誉），覆盖 `register` / `resend` / `forgot-password`。
 * 口径**只计真发出的信**（`recordSendGates` 在信发出之后调），否则被拒的人猛打就能把当日发信额度烧光。
 * 判定顺序：同邮箱间隔 → 同邮箱 小时/日 → 来源 IP 小时/日 → 全站 分钟/小时/日（三档必须逐级生效）。
 */

import { startOfChinaDayMs } from '@/agent/quota/periodKey';
import {
  DAY_MS,
  floorToWindowMs,
  HOUR_MS,
  MINUTE_MS,
  readRateWindowCounts,
  recordRateWindows,
  sweepRateWindows,
  type RateWindowStore,
} from '@/lib/rateWindow';
import { readGateSettings, type GateSettings } from '@/lib/authLimits/gateSettings';
import type { PrismaClient } from '@/generated/prisma/client';

/** 只声明本模块用到的那三项能力（探针可注入替代品） */
export type SendGateStore = RateWindowStore &
  Pick<PrismaClient, 'verificationToken' | 'setting'>;

/**
 * 同邮箱最小间隔（秒）：拦「连点重发」，三条发信路共用。
 * 读的是该邮箱最近一行 token 的落账时刻 ⇒ 是**真间隔**；激活信与重置信**共用一个间隔**（不分用途）。
 */
export const EMAIL_SEND_COOLDOWN_SECONDS = 60;

/** 留常量的四档（弱身份口径：一个邮箱 / 一个 IP 在窗口内最多几封） */
export const SEND_GATE_LIMITS = {
  emailPerHour: 5,
  emailPerDay: 10,
  ipPerHour: 10,
  ipPerDay: 20,
} as const;

/** 全站发信桶 —— 后台「今天发出去几封」读的就是 `day` 这一档 */
export const SEND_ALL_BUCKETS = {
  minute: 'auth-send-minute',
  hour: 'auth-send-hour',
  day: 'auth-send-day',
} as const;

export function emailHourBucket(email: string): string {
  return `auth-email-hour:${normalizeEmailKey(email)}`;
}

export function emailDayBucket(email: string): string {
  return `auth-email-day:${normalizeEmailKey(email)}`;
}

export function ipHourBucket(ip: string): string {
  return `auth-ip-hour:${ip}`;
}

export function ipDayBucket(ip: string): string {
  return `auth-ip-day:${ip}`;
}

/** 桶键归一到「同一个邮箱只有一种写法」：三条端点的入参已经 trim + 小写，这里再兜一次 */
function normalizeEmailKey(email: string): string {
  return email.trim().toLowerCase();
}

export type SendGateName =
  | 'email-interval'
  | 'email-hour'
  | 'email-day'
  | 'ip-hour'
  | 'ip-day'
  | 'all-minute'
  | 'all-hour'
  | 'all-day';

export interface SendGateRejection {
  ok: false;
  status: 429;
  gate: SendGateName;
  msg: string;
  remainSeconds: number;
}

/** 一个待判窗口：桶 + 窗口起点 + 窗口长度（判定取 limit，补记只用桶与窗口） */
interface SendGateWindow {
  gate: SendGateName;
  bucket: string;
  windowStart: number;
  windowMs: number;
}

/** 三条端点都要传进来的那点上下文 */
interface SendGateInput {
  email: string;
  requestIp: string | null;
  now: number;
}

/** 窗口与桶的**唯一出处**：判定与补记都从这里取，两边不可能漂移 */
function buildSendGateWindows(input: SendGateInput): SendGateWindow[] {
  const minuteStart = floorToWindowMs(input.now, MINUTE_MS);
  const hourStart = floorToWindowMs(input.now, HOUR_MS);
  const dayStart = startOfChinaDayMs(input.now);

  const windows: SendGateWindow[] = [
    {
      gate: 'email-hour',
      bucket: emailHourBucket(input.email),
      windowStart: hourStart,
      windowMs: HOUR_MS,
    },
    {
      gate: 'email-day',
      bucket: emailDayBucket(input.email),
      windowStart: dayStart,
      windowMs: DAY_MS,
    },
  ];

  if (input.requestIp) {
    windows.push(
      {
        gate: 'ip-hour',
        bucket: ipHourBucket(input.requestIp),
        windowStart: hourStart,
        windowMs: HOUR_MS,
      },
      {
        gate: 'ip-day',
        bucket: ipDayBucket(input.requestIp),
        windowStart: dayStart,
        windowMs: DAY_MS,
      },
    );
  }

  windows.push(
    {
      gate: 'all-minute',
      bucket: SEND_ALL_BUCKETS.minute,
      windowStart: minuteStart,
      windowMs: MINUTE_MS,
    },
    {
      gate: 'all-hour',
      bucket: SEND_ALL_BUCKETS.hour,
      windowStart: hourStart,
      windowMs: HOUR_MS,
    },
    {
      gate: 'all-day',
      bucket: SEND_ALL_BUCKETS.day,
      windowStart: dayStart,
      windowMs: DAY_MS,
    },
  );

  return windows;
}

/** 各档上限：全站三档来自 `Setting`（可调），其余四档是常量 */
function limitOf(gate: SendGateName, settings: GateSettings): number {
  switch (gate) {
    case 'all-minute':
      return settings.sendPerMinute;
    case 'all-hour':
      return settings.sendPerHour;
    case 'all-day':
      return settings.sendPerDay;
    case 'email-hour':
      return SEND_GATE_LIMITS.emailPerHour;
    case 'email-day':
      return SEND_GATE_LIMITS.emailPerDay;
    case 'ip-hour':
      return SEND_GATE_LIMITS.ipPerHour;
    case 'ip-day':
      return SEND_GATE_LIMITS.ipPerDay;
    default:
      // `email-interval` 不走窗口计数（它读 token 行的真间隔），不该到这里
      return 0;
  }
}

/**
 * 发信前的判定：先看同邮箱间隔（真间隔），再看七个窗口桶。
 * 时钟由调用方给（`now`）—— 一轮请求里判定与补记必须用**同一个**时刻，否则跨窗口边界会记到别的桶上。
 */
export async function checkSendGates(
  params: SendGateInput & { settings?: GateSettings },
  store: SendGateStore,
): Promise<{ ok: true } | SendGateRejection> {
  const settings = params.settings ?? (await readGateSettings(store));

  const latestToken = await store.verificationToken.findFirst({
    where: { identifier: normalizeEmailKey(params.email) },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (latestToken) {
    const elapsedSeconds = Math.floor((params.now - latestToken.createdAt.getTime()) / 1000);
    if (elapsedSeconds < EMAIL_SEND_COOLDOWN_SECONDS) {
      const remainSeconds = EMAIL_SEND_COOLDOWN_SECONDS - elapsedSeconds;
      return {
        ok: false,
        status: 429,
        gate: 'email-interval',
        msg: `发送过于频繁，请等待 ${remainSeconds} 秒后再试`,
        remainSeconds,
      };
    }
  }

  const windows = buildSendGateWindows(params);
  const counts = await readRateWindowCounts(windows, store);

  for (const window of windows) {
    const used = counts.get(window.bucket) ?? 0;
    if (used >= limitOf(window.gate, settings)) {
      return {
        ok: false,
        status: 429,
        gate: window.gate,
        msg: '发送过于频繁，请稍后再试',
        remainSeconds: Math.max(
          1,
          Math.ceil((window.windowStart + window.windowMs - params.now) / 1000),
        ),
      };
    }
  }

  return { ok: true };
}

/** 信**发出之后**补记这一枪（只计成功），并顺手清掉过期窗口行（惰性，无 cron） */
export async function recordSendGates(params: SendGateInput, store: SendGateStore): Promise<void> {
  await recordRateWindows(buildSendGateWindows(params), store);
  await sweepRateWindows(store, params.now);
}
