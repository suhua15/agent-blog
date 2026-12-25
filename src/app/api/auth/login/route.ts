import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { createSession, setSessionCookie, verifyPassword } from '@/lib/auth';
import { formatDateTime } from '@/lib/utils/format';
import {
  checkRequestGates,
  loginAccountKey,
  loginLockedMessage,
  readLoginFailureLock,
  recordLoginFailure,
} from '@/lib/authLimits/requestGates';

/**
 * 登录：请求级闸 + 每账号失败锁 → bcrypt 校验 → 轮换会话。
 * 失败不区分「邮箱不存在 / 密码错误」，避免枚举；两道闸都排在 bcrypt **之前**
 * （cost 12 的校验是这条端点最大的 CPU 开销，见 docs/topics/用户管理方案.md §9 第 6 条）。
 */
export async function POST(request: Request) {
  let body: { email?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, msg: '请求格式错误' }, { status: 400 });
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !password) {
    return NextResponse.json({ ok: false, msg: '请填写邮箱和密码' }, { status: 400 });
  }

  const requestGate = await checkRequestGates({ headers: request.headers }, prisma);
  if (!requestGate.ok) {
    return NextResponse.json(
      { ok: false, msg: requestGate.msg, remainSeconds: requestGate.remainSeconds },
      { status: requestGate.status }
    );
  }

  // 失败锁：先判再 bcrypt —— 不判的话，猛打一个已知存在的邮箱就是白送 CPU
  const accountKey = loginAccountKey(email);
  const lock = await readLoginFailureLock({ accountKey }, prisma);
  if (lock.locked) {
    return NextResponse.json(
      { ok: false, msg: loginLockedMessage(lock.remainSeconds), remainSeconds: lock.remainSeconds },
      { status: 429 }
    );
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !(await verifyPassword(password, user.password))) {
    await recordLoginFailure({ accountKey }, prisma);
    return NextResponse.json({ ok: false, msg: '邮箱或密码错误' }, { status: 401 });
  }
  if (user.banned) {
    if (user.bannedUntil && user.bannedUntil.getTime() <= Date.now()) {
      // 封禁到期自动解封
      await prisma.user.update({
        where: { id: user.id },
        data: { banned: false, bannedUntil: null, banReason: null },
      });
    } else {
      const reasonMsg = user.banReason ? `，原因：${user.banReason}` : '';
      const untilMsg = user.bannedUntil ? `，解封时间：${formatDateTime(user.bannedUntil)}` : '（永久封禁）';
      return NextResponse.json({ ok: false, msg: `该账号已被封禁${untilMsg}${reasonMsg}` }, { status: 403 });
    }
  }

  const token = await createSession(user.id);
  const response = NextResponse.json({
    ok: true,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
  setSessionCookie(response, token);
  return response;
}
