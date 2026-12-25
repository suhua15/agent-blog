import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { sendResetPasswordEmail } from '@/lib/email';
import { getSessionUser } from '@/lib/auth';
import { checkRequestGates } from '@/lib/authLimits/requestGates';
import { resolveRequestIp } from '@/lib/authLimits/requestIp';
import { checkSendGates, recordSendGates } from '@/lib/authLimits/sendGates';

/**
 * 发送重置密码邮件（支持双入口）：
 * 1. 登录页公开入口：用户传入 email
 * 2. 后台账户安全入口：如果已登录且未传 email，自动取当前用户的 email
 */
export async function POST(request: Request) {
  // 请求级闸（含被拒的尝试）
  const requestGate = await checkRequestGates({ headers: request.headers }, prisma);
  if (!requestGate.ok) {
    return NextResponse.json(
      { ok: false, msg: requestGate.msg, remainSeconds: requestGate.remainSeconds },
      { status: requestGate.status }
    );
  }

  let body: { email?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    // 允许空 body（如果用户已登录，会自动取当前用户邮箱）
  }

  let email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

  // 如果未传 email，尝试从当前登录会话中获取
  if (!email) {
    const currentUser = await getSessionUser();
    if (currentUser?.email) {
      email = currentUser.email.toLowerCase();
    }
  }

  if (!email) {
    return NextResponse.json({ ok: false, msg: '请提供注册邮箱地址' }, { status: 400 });
  }

  // 查询用户是否存在
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true },
  });

  if (!user) {
    // 提示该邮箱未注册
    return NextResponse.json({ ok: false, msg: '未找到该邮箱关联的账号' }, { status: 404 });
  }

  // 发信闸：同邮箱间隔（真间隔）+ 七档窗口计数 —— 口径与文案都由 `sendGates` 一处给
  const requestIp = resolveRequestIp(request.headers);
  const now = Date.now();
  const sendGate = await checkSendGates({ email, requestIp, now }, prisma);
  if (!sendGate.ok) {
    return NextResponse.json(
      { ok: false, msg: sendGate.msg, remainSeconds: sendGate.remainSeconds },
      { status: sendGate.status }
    );
  }

  try {
    const result = await sendResetPasswordEmail({
      name: user.name,
      email: user.email,
    });

    // 信发出去了才算一枪（发信闸只计成功），并顺手清掉过期窗口行
    await recordSendGates({ email, requestIp, now }, prisma);

    return NextResponse.json({
      ok: true,
      msg: '重置密码邮件已发送，请前往邮箱查收',
      email: user.email,
      simulated: result.simulated ?? false,
    });
  } catch (error) {
    console.error('发送重置密码邮件失败:', error);
    return NextResponse.json(
      { ok: false, msg: error instanceof Error ? error.message : '邮件发送失败，请稍后重试' },
      { status: 500 }
    );
  }
}
