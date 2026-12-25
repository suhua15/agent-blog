import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSessionUserStateByToken, SESSION_COOKIE } from '@/lib/auth';
import { resolveRequestIp } from '@/lib/authLimits/requestIp';
import { lookupRegion } from '@/lib/geo/region';
import { consumeRateWindow, floorToWindowMs, HOUR_MS, MINUTE_MS } from '@/lib/rateWindow';

/**
 * 问答身份解析：登录会话优先；否则按来源 IP 取游客身份（IPv6 按 /64 共享一个身份）。
 * 游客不是登录态；建行有独立闸，额度页只读不写；封禁会话**不回落**游客。
 */
export type AskActor =
  | { kind: 'user'; id: string; role: string; name: string }
  | { kind: 'guest'; id: string; role: 'guest'; name: string; ip: string };

/** 只读身份：游客行可能尚未建立（额度页不落库），`id` 为 null */
export type AskIdentity =
  | { kind: 'user'; id: string; role: string; name: string }
  | { kind: 'guest'; id: string | null; role: 'guest'; name: string; ip: string };

/** 游客身份只读结果：`null` 表示没有可用身份（无 IP / 未配密钥） */
export type GuestIdentity = { userId: string | null; ip: string; name: string };

const GUEST_LAST_SEEN_THROTTLE_MS = 60 * 1000;
const GUEST_NAME_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const GUEST_NAME_PREFIX = '游客';
/** 桩行的密码哈希：明文为一次性随机串，无人知晓；开启 banned 后登录入口也不会放行 */
const GUEST_STUB_PASSWORD = '$2b$12$K78sWMhLVBQB4MSAsnrQBuVChFgCuBaMh0./ay82vODDueEYkCVwW';

/** 建行闸：全局每分钟 / 单 IP 每小时 / 全表存量上限 —— 防「换地址刷身份」把 SQLite 写爆 */
const GUEST_CREATE_LIMITS = {
  globalPerMinute: 20,
  ipPerHour: 10,
  maxVisitors: 5_000,
} as const;

let warnedMissingSecret = false;

/** 把 IPv6 展开成 8 组 4 位小写十六进制（含内嵌 IPv4 尾段） */
function expandIPv6(ip: string): string[] {
  let value = ip;
  const lastColon = value.lastIndexOf(':');
  const last = value.slice(lastColon + 1);
  if (last.includes('.')) {
    const octets = last.split('.').map((part) => Number(part));
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const [head, tail] = value.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail === undefined ? [] : tail ? tail.split(':') : [];
  const missing = Math.max(0, 8 - headParts.length - tailParts.length);
  return [...headParts, ...Array(missing).fill('0'), ...tailParts].map((group) =>
    group.padStart(4, '0').toLowerCase(),
  );
}

function stripLeadingZeros(group: string): string {
  return group.replace(/^0+(?=.)/, '');
}

/** RFC 5952 规范形式：小写、去前导零、最长且靠前的零段压成 `::` */
function formatIPv6(groups: string[]): string {
  const stripped = groups.map(stripLeadingZeros);
  let bestStart = -1;
  let bestLength = 0;
  let runStart = -1;
  let runLength = 0;
  for (let index = 0; index < stripped.length; index += 1) {
    if (stripped[index] === '0') {
      if (runStart === -1) runStart = index;
      runLength += 1;
      if (runLength > bestLength) {
        bestLength = runLength;
        bestStart = runStart;
      }
    } else {
      runStart = -1;
      runLength = 0;
    }
  }
  if (bestLength < 2) return stripped.join(':');
  const before = stripped.slice(0, bestStart).join(':');
  const after = stripped.slice(bestStart + bestLength).join(':');
  return `${before}::${after}`;
}

/** 归一化来源 IP：去端口 / 方括号 / 作用域，IPv4-mapped IPv6 还原成 IPv4，IPv6 转 RFC 5952 */
export function normalizeGuestIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;

  if (value.startsWith('[')) {
    const closing = value.indexOf(']');
    if (closing === -1) return null;
    value = value.slice(1, closing);
  } else if (isIP(value) === 0) {
    const lastColon = value.lastIndexOf(':');
    const withoutPort = lastColon === -1 ? value : value.slice(0, lastColon);
    if (isIP(withoutPort) === 4) value = withoutPort;
  }

  const scopeIndex = value.indexOf('%');
  if (scopeIndex !== -1) value = value.slice(0, scopeIndex);

  value = value.toLowerCase();
  if (value.startsWith('::ffff:') && isIP(value.slice(7)) === 4) value = value.slice(7);
  const family = isIP(value);
  if (family === 4) return value;
  if (family === 6) return formatIPv6(expandIPv6(value));
  return null;
}

/** 身份键：IPv4 用完整地址；IPv6 用 /64 前缀（一个订阅者的地址池共用一个身份） */
export function guestIdentityKey(ip: string): string {
  if (isIP(ip) === 4) return ip;
  const prefix = expandIPv6(ip).slice(0, 4).map(stripLeadingZeros).join(':');
  return `${prefix}::/64`;
}

function readGuestSecret(): string | null {
  const secret = process.env.GUEST_IP_SECRET;
  if (secret) return secret;
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn('[Guest] 缺少 GUEST_IP_SECRET，游客问答关闭');
  }
  return null;
}

function digestKey(secret: string, key: string): string {
  return createHmac('sha256', secret).update(key).digest('hex').slice(0, 16);
}

/** 名字由 HMAC(身份键) 确定性派生：额度页不落库也能先显示同一个名字 */
function guestNameFromKey(key: string): string {
  let suffix = '';
  for (let index = 0; index < 6; index += 1) {
    const byte = Number.parseInt(key.slice(index * 2, index * 2 + 2), 16);
    suffix += GUEST_NAME_ALPHABET[byte % GUEST_NAME_ALPHABET.length];
  }
  return `${GUEST_NAME_PREFIX}${suffix}`;
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'P2002';
}

/** 建行前的一次性闸（含被拒的尝试）；通过后还要看存量上限 */
async function allowGuestCreation(ipKey: string, nowMs: number): Promise<boolean> {
  const [global, perIp] = await Promise.all([
    consumeRateWindow(
      {
        bucket: 'guest-create-all',
        windowStart: floorToWindowMs(nowMs, MINUTE_MS),
        windowMs: MINUTE_MS,
        limit: GUEST_CREATE_LIMITS.globalPerMinute,
        now: nowMs,
      },
      prisma,
    ),
    consumeRateWindow(
      {
        bucket: `guest-create:${ipKey}`,
        windowStart: floorToWindowMs(nowMs, HOUR_MS),
        windowMs: HOUR_MS,
        limit: GUEST_CREATE_LIMITS.ipPerHour,
        now: nowMs,
      },
      prisma,
    ),
  ]);
  if (!global.allowed || !perIp.allowed) return false;
  const total = await prisma.guestVisitor.count();
  return total < GUEST_CREATE_LIMITS.maxVisitors;
}

/**
 * 取或建游客身份。`create=false` 只读：行不存在时返回 `userId: null` 与派生名，不写库。
 * `lastSeenAt` 按 60 秒节流更新；`ip` 每次变化立即刷新，`ipKey` 缺失时补齐（老行迁移）。
 */
export async function resolveGuestIdentity(
  ip: string,
  options: { create: boolean; nowMs?: number },
): Promise<GuestIdentity | null> {
  const secret = readGuestSecret();
  if (!secret) return null;
  const ipKey = guestIdentityKey(ip);
  const stubKey = digestKey(secret, ipKey);
  const name = guestNameFromKey(stubKey);
  const now = options.nowMs ?? Date.now();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing =
      (await prisma.guestVisitor.findUnique({ where: { ipKey } })) ??
      (await prisma.guestVisitor.findFirst({ where: { ipKey: null, ip } }));
    if (existing) {
      // 只读身份（额度页）不写库；老行缺 ipKey 的补齐也只放在发问路径
      const needsIdentityWrite = options.create && (existing.ip !== ip || existing.ipKey !== ipKey);
      const needsSeenWrite =
        options.create && now - existing.lastSeenAt.getTime() >= GUEST_LAST_SEEN_THROTTLE_MS;
      if (needsIdentityWrite || needsSeenWrite) {
        await prisma.guestVisitor.update({
          where: { id: existing.id },
          data: { ip, ipKey, ...(needsSeenWrite ? { lastSeenAt: new Date(now) } : {}) },
        });
      }
      return { userId: existing.userId, ip, name: existing.name };
    }

    if (!options.create) return { userId: null, ip, name };
    if (!(await allowGuestCreation(ipKey, now))) {
      console.warn('[Guest] 建行闸拒绝：本次不分配游客身份', { ipKey });
      return null;
    }

    const region = lookupRegion(ip);
    try {
      const created = await prisma.$transaction(async (tx) => {
        const stub = await tx.user.create({
          data: {
            name: `guest:${stubKey}`,
            email: `guest+${stubKey}@guest.invalid`,
            password: GUEST_STUB_PASSWORD,
            role: 'guest',
            banned: true,
          },
        });
        return tx.guestVisitor.create({
          data: {
            userId: stub.id,
            ip,
            ipKey,
            name,
            country: region?.country ?? null,
            province: region?.province ?? null,
            city: region?.city ?? null,
          },
        });
      });
      return { userId: created.userId, ip: created.ip, name: created.name };
    } catch (error) {
      // 并发撞 ipKey / 摘要撞车都走回读；其余错误照抛
      if (!isUniqueViolation(error)) throw error;
    }
  }

  const fallback = await prisma.guestVisitor.findUnique({ where: { ipKey } });
  if (fallback) return { userId: fallback.userId, ip, name: fallback.name };
  return null;
}

/** 问答入口用：游客行会按建行闸落库；封禁会话直接拒绝，不回落游客 */
export async function resolveAskActor(request: NextRequest): Promise<AskActor | null> {
  const session = await getSessionUserStateByToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (session.state === 'valid') {
    return { kind: 'user', id: session.user.id, role: session.user.role, name: session.user.name };
  }
  if (session.state === 'banned') return null;

  const ip = normalizeGuestIp(resolveRequestIp(request.headers));
  if (!ip) return null;
  const guest = await resolveGuestIdentity(ip, { create: true });
  if (!guest?.userId) return null;
  return { kind: 'guest', id: guest.userId, role: 'guest', name: guest.name, ip: guest.ip };
}

/** 额度页用：不建行（游客行只在真正发问时落库） */
export async function resolveAskIdentity(request: NextRequest): Promise<AskIdentity | null> {
  const session = await getSessionUserStateByToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (session.state === 'valid') {
    return { kind: 'user', id: session.user.id, role: session.user.role, name: session.user.name };
  }
  if (session.state === 'banned') return null;

  const ip = normalizeGuestIp(resolveRequestIp(request.headers));
  if (!ip) return null;
  const guest = await resolveGuestIdentity(ip, { create: false });
  if (!guest) return null;
  return { kind: 'guest', id: guest.userId, role: 'guest', name: guest.name, ip: guest.ip };
}
