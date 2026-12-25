import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { createSession, hashPassword, setSessionCookie } from '@/lib/auth';

/** 重置密码：校验 Token 与过期 → 事务改密 + 销毁 Token → 轮换会话并自动登录 */
export async function POST(request: Request) {
  let body: { token?: unknown; newPassword?: unknown; confirmPassword?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, msg: '请求参数格式错误' }, { status: 400 });
  }

  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
  const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

  if (!token) {
    return NextResponse.json({ ok: false, msg: '缺少重置凭据' }, { status: 400 });
  }
  if (!newPassword || !confirmPassword) {
    return NextResponse.json({ ok: false, msg: '请填写新密码' }, { status: 400 });
  }
  if (newPassword !== confirmPassword) {
    return NextResponse.json({ ok: false, msg: '两次输入的密码不一致' }, { status: 400 });
  }
  if (newPassword.length < 6) {
    return NextResponse.json({ ok: false, msg: '密码至少 6 位' }, { status: 400 });
  }

  const record = await prisma.verificationToken.findUnique({
    where: { token },
  });

  if (!record || record.type !== 'RESET_PASSWORD') {
    return NextResponse.json({ ok: false, msg: '重置链接无效或已被使用' }, { status: 400 });
  }

  if (record.expiresAt.getTime() < Date.now()) {
    await prisma.verificationToken.delete({ where: { id: record.id } }).catch(() => undefined);
    return NextResponse.json({ ok: false, msg: '重置链接已过期，请重新申请' }, { status: 410 });
  }

  const email = record.identifier;
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, role: true },
  });

  if (!user) {
    await prisma.verificationToken.delete({ where: { id: record.id } }).catch(() => undefined);
    return NextResponse.json({ ok: false, msg: '对应账号不存在' }, { status: 404 });
  }

  // 事务更新密码 + 销毁令牌
  const newHash = await hashPassword(newPassword);
  try {
    await runWithWriteRetry('auth.resetPassword', () =>
      prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: { password: newHash },
        });
        await tx.verificationToken.delete({
          where: { id: record.id },
        });
      }),
    );
  } catch (error) {
    console.error('更新用户密码失败:', error);
    return NextResponse.json({ ok: false, msg: '密码重置失败，请稍后重试' }, { status: 500 });
  }

  // 重置成功后签发新会话并自动登录
  const sessionToken = await createSession(user.id);
  const response = NextResponse.json({
    ok: true,
    msg: '密码重置成功！',
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
  setSessionCookie(response, sessionToken);

  return response;
}
