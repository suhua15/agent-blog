import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { compare, hash } from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import type { SessionUser } from '@/types';

/** 会话 cookie 名（HttpOnly，客户端不可读） */
export const SESSION_COOKIE = 'suhua.session';

const BCRYPT_COST = 12;
const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 天（秒）

export function hashPassword(password: string): Promise<string> {
  return hash(password, BCRYPT_COST);
}

export function verifyPassword(password: string, hashed: string): Promise<boolean> {
  return compare(password, hashed);
}

/** cookie 选项：HttpOnly + SameSite=Lax + Secure(仅生产)；本地 http 开发不加 Secure */
function sessionCookieOptions(maxAge = SESSION_MAX_AGE) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}

/**
 * 为用户创建新会话并返回 token。
 * 每次登录轮换：先删除该用户旧会话，保证单会话、旧 token 立即失效。
 */
export async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString('hex');
  await runWithWriteRetry('session.rotate', async () => {
    await prisma.session.deleteMany({ where: { userId } });
    await prisma.session.create({
      data: {
        userId,
        token,
        expiresAt: new Date(Date.now() + SESSION_MAX_AGE * 1000),
      },
    });
  });
  return token;
}

/** 在响应上写入会话 cookie */
export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
}

/** 在响应上清除会话 cookie */
export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE, '', sessionCookieOptions(0));
}

/**
 * 会话 token 的解析结果：`none` = 没带 cookie；`expired` = 不存在或已过期；
 * `banned` = 账号被封禁（调用方据此决定是否 fail closed，不要与「匿名」混为一谈）。
 */
export type SessionTokenState =
  | { state: 'none' }
  | { state: 'expired' }
  | { state: 'banned' }
  | { state: 'valid'; user: SessionUser };

/**
 * 按 token 解析会话状态（带失败原因）；过期行顺手删除，封禁到期的账号顺手解封。
 * proxy 与 route handler 共用（proxy 用 request.cookies，勿在此直接读 cookies()）。
 */
export async function getSessionUserStateByToken(token: string | undefined): Promise<SessionTokenState> {
  if (!token) return { state: 'none' };
  const session = await prisma.session.findUnique({
    where: { token },
    include: { user: true },
  });
  if (!session) return { state: 'expired' };
  if (session.expiresAt.getTime() < Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return { state: 'expired' };
  }
  if (session.user.banned) {
    if (session.user.bannedUntil && session.user.bannedUntil.getTime() <= Date.now()) {
      // 封禁时间已到期，自动解除封禁
      await prisma.user.update({
        where: { id: session.user.id },
        data: { banned: false, bannedUntil: null, banReason: null },
      });
    } else {
      return { state: 'banned' };
    }
  }
  return {
    state: 'valid',
    user: {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      role: session.user.role,
    },
  };
}

/** 按 token 解析当前会话用户；无效/过期/封禁返回 null */
export async function getSessionUserByToken(token: string | undefined): Promise<SessionUser | null> {
  const state = await getSessionUserStateByToken(token);
  return state.state === 'valid' ? state.user : null;
}

/** 从请求 cookie 解析当前会话用户（服务端组件 / route handler 用） */
export async function getSessionUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  return getSessionUserByToken(cookieStore.get(SESSION_COOKIE)?.value);
}

/**
 * 当前会话用户必须是 admin，否则返回 null。
 * 管理 API 内部二次校验用（不信任 proxy 单层守卫，设计 §6.2）。
 */
export async function getAdminUser(): Promise<SessionUser | null> {
  const user = await getSessionUser();
  return user && user.role === 'admin' ? user : null;
}

/** 销毁当前请求携带的会话（登出用） */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (token) {
    await runWithWriteRetry('session.destroy', () => prisma.session.deleteMany({ where: { token } }));
  }
}
