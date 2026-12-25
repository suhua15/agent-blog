import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { createSession, setSessionCookie } from '@/lib/auth';
import { checkRequestGates } from '@/lib/authLimits/requestGates';
import { checkActivationQuota } from '@/lib/authLimits/activationQuota';

/** 激活账号：校验 Token → 事务建 User + 删 Token → 签发会话（请求级闸见 authLimits） */
export async function POST(request: Request) {
  // 请求级闸（含被拒的尝试）：激活端点也在洪水面上，且它比注册更贵（要建行）
  const requestGate = await checkRequestGates({ headers: request.headers }, prisma);
  if (!requestGate.ok) {
    return NextResponse.json(
      { ok: false, msg: requestGate.msg, remainSeconds: requestGate.remainSeconds },
      { status: requestGate.status },
    );
  }

  let body: { token?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, msg: '请求参数格式错误' }, { status: 400 });
  }

  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!token) {
    return NextResponse.json({ ok: false, msg: '缺少验证令牌' }, { status: 400 });
  }

  const record = await prisma.verificationToken.findUnique({
    where: { token },
  });

  if (!record || record.type !== 'REGISTER') {
    return NextResponse.json({ ok: false, msg: '验证链接无效或已失效' }, { status: 400 });
  }

  if (record.expiresAt.getTime() < Date.now()) {
    // 已过期，清理旧记录
    await prisma.verificationToken.delete({ where: { id: record.id } }).catch(() => undefined);
    return NextResponse.json({ ok: false, msg: '验证链接已过期，请重新申请注册' }, { status: 410 });
  }

  if (!record.payload) {
    return NextResponse.json({ ok: false, msg: '注册凭据异常，请重新注册' }, { status: 400 });
  }

  let payload: { name?: string; passwordHash?: string };
  try {
    payload = JSON.parse(record.payload);
  } catch {
    return NextResponse.json({ ok: false, msg: '注册数据解析失败' }, { status: 500 });
  }

  const { name, passwordHash } = payload;
  const email = record.identifier;

  if (!name || !passwordHash || !email) {
    return NextResponse.json({ ok: false, msg: '注册数据不完整' }, { status: 400 });
  }

  // 检查是否在验证期间已被占用
  const conflictUser = await prisma.user.findFirst({
    where: { OR: [{ email }, { name }] },
    select: { email: true, name: true },
  });
  if (conflictUser) {
    await prisma.verificationToken.delete({ where: { id: record.id } }).catch(() => undefined);
    const taken = conflictUser.email === email ? '该邮箱已被注册' : '该用户名已被占用';
    return NextResponse.json({ ok: false, msg: taken }, { status: 409 });
  }

  // 事务：判激活名额 + 创建正式用户 + 销毁令牌 —— 名额判在**同一事务**里 ⇒ 并发不超发（P0-23 先例）
  let activated;
  try {
    activated = await runWithWriteRetry('auth.verify', () =>
      prisma.$transaction(async (tx) => {
        const quota = await checkActivationQuota({ stage: 'verify' }, tx);
        if (!quota.ok) return { ok: false as const, quota };

        const user = await tx.user.create({
          data: {
            name,
            email,
            password: passwordHash,
            role: 'user',
          },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
        });

        await tx.verificationToken.delete({
          where: { id: record.id },
        });

        return { ok: true as const, user };
      }),
    );
  } catch (error) {
    console.error('激活用户落库失败:', error);
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
      return NextResponse.json({ ok: false, msg: '邮箱或用户名已被占用' }, { status: 409 });
    }
    return NextResponse.json({ ok: false, msg: '账号激活失败，请重试' }, { status: 500 });
  }

  // 名额满了就不建行：告诉他明天重新注册即可（这封邮件不必再等）
  if (!activated.ok) {
    return NextResponse.json(
      { ok: false, msg: activated.quota.msg },
      { status: activated.quota.status },
    );
  }

  const newUser = activated.user;

  // 签发会话 Cookie，激活即登录
  const sessionToken = await createSession(newUser.id);
  const response = NextResponse.json({
    ok: true,
    msg: '账号激活成功！',
    user: newUser,
  });
  setSessionCookie(response, sessionToken);

  return response;
}
