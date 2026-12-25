import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { sendMail } from '@/lib/email/mailer';
import { renderVerifyEmailHtml } from '@/lib/email/templates/verify-email';
import { REGISTER_TOKEN_EXPIRY_SECONDS } from '@/lib/email';
import { randomBytes } from 'node:crypto';
import { checkRequestGates } from '@/lib/authLimits/requestGates';
import { resolveRequestIp } from '@/lib/authLimits/requestIp';
import { checkSendGates, recordSendGates } from '@/lib/authLimits/sendGates';

/**
 * 重新发送注册验证邮件接口
 * 限制 = 请求级闸 + 发信闸（同邮箱真间隔 60 秒、同邮箱 小时/日、来源 IP 小时/日、全站 分钟/小时/日），
 * 判定与文案都在 `src/lib/authLimits/sendGates.ts`；口径见 docs/topics/用户管理方案.md §9 第 6 条。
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

  let body: { email?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, msg: '请求参数格式错误' }, { status: 400 });
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email) {
    return NextResponse.json({ ok: false, msg: '请提供邮箱地址' }, { status: 400 });
  }

  // 检查是否已经正式注册
  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (existingUser) {
    return NextResponse.json({ ok: false, msg: '该邮箱已完成注册，可直接登录' }, { status: 400 });
  }

  // 查找待激活的验证令牌记录（基于复合唯一约束精准查找）
  const record = await prisma.verificationToken.findUnique({
    where: {
      identifier_type: { identifier: email, type: 'REGISTER' },
    },
  });

  if (!record || !record.payload) {
    return NextResponse.json({ ok: false, msg: '未找到待激活的注册信息，请重新注册' }, { status: 404 });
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

  let payload: { name?: string; passwordHash?: string };
  try {
    payload = JSON.parse(record.payload);
  } catch {
    return NextResponse.json({ ok: false, msg: '注册数据解析失败，请重新注册' }, { status: 500 });
  }

  const name = payload.name || '朋友';

  // 轮换新 Token 并刷新过期时间
  const newToken = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + REGISTER_TOKEN_EXPIRY_SECONDS * 1000);

  await runWithWriteRetry('verificationToken.resend', () =>
    prisma.verificationToken.update({
      where: { id: record.id },
      data: {
        token: newToken,
        expiresAt,
        createdAt: new Date(),
      },
    }),
  );

  try {
    const { subject, html, text } = renderVerifyEmailHtml({
      name,
      email,
      token: newToken,
    });

    const result = await sendMail({
      to: email,
      subject,
      html,
      text,
    });

    // 信发出去了才算一枪（发信闸只计成功），并顺手清掉过期窗口行
    await recordSendGates({ email, requestIp, now }, prisma);

    return NextResponse.json({
      ok: true,
      msg: '验证邮件已重新发送，请查收',
      simulated: result.simulated ?? false,
    });
  } catch (error) {
    console.error('重新发送验证邮件失败:', error);
    return NextResponse.json(
      { ok: false, msg: error instanceof Error ? error.message : '邮件发送失败，请稍后重试' },
      { status: 500 }
    );
  }
}
