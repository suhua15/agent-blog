/**
 * 第一道防线 · **请求级**闸（P0-25）：覆盖 `register` / `login` / `verify` / `resend` / `forgot-password`，
 * 作用是在 bcrypt 之前挡掉洪水（这几条端点都是「未鉴权 + cost 12」的 CPU 放大器）。口径**含被拒的尝试** ——
 * 一路递增，否则被拒之后接着打不积累，限流形同虚设。顺序：全站 → 来源 IP（取不到 IP 就只走全站）。
 */

import {
  consumeRateWindow,
  floorToWindowMs,
  MINUTE_MS,
  QUARTER_HOUR_MS,
  readRateWindowCounts,
  recordRateWindows,
  type RateWindowStore,
} from '@/lib/rateWindow';
import { resolveRequestIp } from '@/lib/authLimits/requestIp';

/** 请求级上限：留常量而**不进 `Setting`** —— 它们是防洪水的技术线，不是站长要调的运营数 */
export const REQUEST_GATE_LIMITS = {
  /** 全站 · 每分钟（对所有 auth 端点合计） */
  allPerMinute: 120,
  /** 来源 IP · 每分钟 */
  ipPerMinute: 10,
} as const;

/** 登录失败锁：15 分钟格内同一账号失败达它即锁到本格结束（**到期自解**，没有解锁语句） */
export const LOGIN_FAILURE_LIMIT = 10;
export const LOGIN_FAILURE_WINDOW_MS = QUARTER_HOUR_MS;

/** 全站请求桶（后台「本分钟请求数」读的就是它） */
export const ALL_REQUEST_BUCKET = 'auth-request-all';

/** 每 IP 请求桶 —— 冒号后是来源 IP，**不是**外键 */
export function ipRequestBucket(ip: string): string {
  return `auth-request:${ip}`;
}

/** 每账号失败桶 —— 冒号后是登录时提交的那个标识（归一化见 `loginAccountKey`） */
export const LOGIN_FAILURE_BUCKET_PREFIX = 'login-fail:';

export function loginFailureBucket(accountKey: string): string {
  return `${LOGIN_FAILURE_BUCKET_PREFIX}${accountKey}`;
}

/** 账号键：失败锁按「你打的那个账号」计 —— 登录只有邮箱这一种标识，trim + 小写后直接用 */
export function loginAccountKey(identifier: string): string {
  return identifier.trim().toLowerCase();
}

export interface RequestGateRejection {
  ok: false;
  status: 429;
  msg: string;
  /** 还要等多少秒才进下一个窗口 —— 前端照它显示倒计时 */
  remainSeconds: number;
}

/** 请求频次闸（全站分钟 → 每 IP 分钟）。两边都按分钟窗口、都**含被拒的尝试**。 */
export async function checkRequestGates(
  params: { headers: Headers; now?: number },
  store: RateWindowStore,
): Promise<{ ok: true } | RequestGateRejection> {
  const now = params.now ?? Date.now();
  const windowStart = floorToWindowMs(now, MINUTE_MS);

  const all = await consumeRateWindow(
    {
      bucket: ALL_REQUEST_BUCKET,
      windowStart,
      windowMs: MINUTE_MS,
      limit: REQUEST_GATE_LIMITS.allPerMinute,
      now,
    },
    store,
  );
  if (!all.allowed) {
    return {
      ok: false,
      status: 429,
      msg: '请求过于频繁，请稍后再试',
      remainSeconds: all.retryAfterSeconds,
    };
  }

  const requestIp = resolveRequestIp(params.headers);
  if (requestIp) {
    const perIp = await consumeRateWindow(
      {
        bucket: ipRequestBucket(requestIp),
        windowStart,
        windowMs: MINUTE_MS,
        limit: REQUEST_GATE_LIMITS.ipPerMinute,
        now,
      },
      store,
    );
    if (!perIp.allowed) {
      return {
        ok: false,
        status: 429,
        msg: '请求过于频繁，请稍后再试',
        remainSeconds: perIp.retryAfterSeconds,
      };
    }
  }

  return { ok: true };
}

/** 登录失败锁的读侧：纯读，不递增 —— 判定发生在 bcrypt 之前 */
export async function readLoginFailureLock(
  params: { accountKey: string; now?: number },
  store: RateWindowStore,
): Promise<{ locked: boolean; failures: number; remainSeconds: number }> {
  const now = params.now ?? Date.now();
  const windowStart = floorToWindowMs(now, LOGIN_FAILURE_WINDOW_MS);
  const bucket = loginFailureBucket(params.accountKey);
  const counts = await readRateWindowCounts([{ bucket, windowStart }], store);
  const failures = counts.get(bucket) ?? 0;

  return {
    locked: failures >= LOGIN_FAILURE_LIMIT,
    failures,
    remainSeconds: Math.max(
      1,
      Math.ceil((windowStart + LOGIN_FAILURE_WINDOW_MS - now) / 1000),
    ),
  };
}

/** 登录失败锁的写侧：**只在密码确实校验失败时**记一枪（登录成功不记，越权的探测也不记） */
export async function recordLoginFailure(
  params: { accountKey: string; now?: number },
  store: RateWindowStore,
): Promise<void> {
  const now = params.now ?? Date.now();
  await recordRateWindows(
    [
      {
        bucket: loginFailureBucket(params.accountKey),
        windowStart: floorToWindowMs(now, LOGIN_FAILURE_WINDOW_MS),
      },
    ],
    store,
  );
}

/** 锁上时的回话文案（往上取整到分钟：说「请 0 分钟后再试」等于没说） */
export function loginLockedMessage(remainSeconds: number): string {
  return `尝试次数过多，请 ${Math.ceil(remainSeconds / 60)} 分钟后再试`;
}
