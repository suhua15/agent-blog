import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getSessionUser, hashPassword, verifyPassword } from '@/lib/auth';

/** 已登录改密：校验旧密码 → 校验新密码 → 更新哈希 */
export async function POST(request: Request) {
  const currentUser = await getSessionUser();
  if (!currentUser) {
    return NextResponse.json({ ok: false, msg: '未登录或登录态已失效' }, { status: 401 });
  }

  let body: { oldPassword?: unknown; newPassword?: unknown; confirmPassword?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, msg: '请求格式错误' }, { status: 400 });
  }

  const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
  const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

  if (!oldPassword || !newPassword || !confirmPassword) {
    return NextResponse.json({ ok: false, msg: '请填写完整信息' }, { status: 400 });
  }
  if (newPassword !== confirmPassword) {
    return NextResponse.json({ ok: false, msg: '两次输入的新密码不一致' }, { status: 400 });
  }
  if (newPassword.length < 6) {
    return NextResponse.json({ ok: false, msg: '新密码至少 6 位' }, { status: 400 });
  }

  // 查询用户密码哈希
  const user = await prisma.user.findUnique({
    where: { id: currentUser.id },
    select: { id: true, password: true },
  });

  if (!user) {
    return NextResponse.json({ ok: false, msg: '用户不存在' }, { status: 404 });
  }

  // 校验旧密码
  const validOld = await verifyPassword(oldPassword, user.password);
  if (!validOld) {
    return NextResponse.json({ ok: false, msg: '当前原密码不正确' }, { status: 400 });
  }

  if (oldPassword === newPassword) {
    return NextResponse.json({ ok: false, msg: '新密码不能与原密码相同' }, { status: 400 });
  }

  // 加密并更新新密码
  const newHash = await hashPassword(newPassword);
  await runWithWriteRetry('user.password', () =>
    prisma.user.update({
      where: { id: user.id },
      data: { password: newHash },
    }),
  );

  return NextResponse.json({
    ok: true,
    msg: '密码修改成功！',
  });
}
