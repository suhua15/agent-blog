import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashPassword } from '@/lib/auth';
import { sendRegisterVerificationEmail } from '@/lib/email';
import { checkRequestGates } from '@/lib/authLimits/requestGates';
import { resolveRequestIp } from '@/lib/authLimits/requestIp';
import { checkSendGates, recordSendGates } from '@/lib/authLimits/sendGates';
import { checkActivationQuota } from '@/lib/authLimits/activationQuota';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 注册接口：
 * 1. 校验入参格式（用户名、邮箱合法性、密码长度）
 * 2. 三道闸：请求级 → 激活名额（友好拦截）→ 发信级，**全都排在 bcrypt 之前**
 * 3. 检查 User 表中用户名和邮箱唯一性
 * 4. 密码 bcrypt 哈希
 * 5. 生成 64 位加密 Token 并暂存至 VerificationToken 表
 * 6. 发送深空鎏金主题的激活邮件；**发出之后**才补记发信计数（发信闸只计成功）
 *
 * 闸的口径、取值与文案见 docs/topics/用户管理方案.md §9 第 6 条。
 */
export async function POST(request: Request) {
  let body: { name?: unknown; email?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, msg: '请求格式错误' }, { status: 400 });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!name || !email || !password) {
    return NextResponse.json({ ok: false, msg: '请填写完整信息' }, { status: 400 });
  }
  if (name.length > 32) {
    return NextResponse.json({ ok: false, msg: '用户名过长（最多 32 个字符）' }, { status: 400 });
  }
  if (!EMAIL_PATTERN.test(email)) {
    return NextResponse.json({ ok: false, msg: '邮箱格式不正确' }, { status: 400 });
  }
  if (password.length < 6) {
    return NextResponse.json({ ok: false, msg: '密码至少 6 位' }, { status: 400 });
  }

  // ① 请求级闸（含被拒的尝试）② 激活名额（友好拦截；权威判定在 `verify`）③ 发信闸
  // 三道都排在 bcrypt 之前：cost 12 的哈希才是这条端点最大的 CPU 开销
  const requestGate = await checkRequestGates({ headers: request.headers }, prisma);
  if (!requestGate.ok) {
    return NextResponse.json(
      { ok: false, msg: requestGate.msg, remainSeconds: requestGate.remainSeconds },
      { status: requestGate.status }
    );
  }

  const activation = await checkActivationQuota({ stage: 'register' }, prisma);
  if (!activation.ok) {
    return NextResponse.json({ ok: false, msg: activation.msg }, { status: activation.status });
  }

  const requestIp = resolveRequestIp(request.headers);
  const now = Date.now();
  const sendGate = await checkSendGates({ email, requestIp, now }, prisma);
  if (!sendGate.ok) {
    return NextResponse.json(
      { ok: false, msg: sendGate.msg, remainSeconds: sendGate.remainSeconds },
      { status: sendGate.status }
    );
  }

  // 检查是否已被正式注册
  const existingUser = await prisma.user.findFirst({
    where: { OR: [{ email }, { name }] },
    select: { email: true, name: true },
  });
  if (existingUser) {
    const taken = existingUser.email === email ? '该邮箱已被注册' : '该用户名已被占用';
    return NextResponse.json({ ok: false, msg: taken }, { status: 409 });
  }

  try {
    const passwordHash = await hashPassword(password);

    // 发送验证邮件（内部会生成并写入 VerificationToken）
    const result = await sendRegisterVerificationEmail({
      name,
      email,
      passwordHash,
    });

    // 信发出去了才算一枪（发信闸只计成功）；沿用判定时的 `now`，免得跨窗口记到别的桶
    await recordSendGates({ email, requestIp, now }, prisma);

    return NextResponse.json({
      ok: true,
      msg: '验证邮件已发送，请前往邮箱激活账号',
      email,
      simulated: result.simulated ?? false,
    });
  } catch (error) {
    console.error('注册邮件发送异常:', error);
    return NextResponse.json(
      { ok: false, msg: error instanceof Error ? error.message : '邮件发送失败，请稍后重试' },
      { status: 500 }
    );
  }
}
