import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';

type RouteContext = { params: Promise<{ id: string }> };

/** PATCH /api/admin/users/:id → 修改封禁状态；body: { banned, duration?, reason? } */
export async function PATCH(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  const { id } = await context.params;

  let body: { banned?: unknown; duration?: unknown; reason?: unknown };
  try {
    body = (await request.json()) as {
      banned?: unknown;
      duration?: unknown;
      reason?: unknown;
    };
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  if (body.banned === undefined || typeof body.banned !== 'boolean') {
    return NextResponse.json({ ok: false, msg: '封禁状态值非法' }, { status: 400 });
  }
  const banned = body.banned;

  // 目标用户存在性检查
  const targetUser = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, banned: true },
  });
  if (!targetUser) {
    return NextResponse.json({ ok: false, msg: '用户不存在' }, { status: 404 });
  }

  // 安全防线：禁止管理员自我封禁
  if (id === admin.id && banned) {
    return NextResponse.json({ ok: false, msg: '不能封禁当前登录的管理员自身' }, { status: 400 });
  }

  let bannedUntil: Date | null = null;
  let banReason: string | null = null;

  if (banned) {
    const duration = typeof body.duration === 'string' ? body.duration : 'forever';
    const now = Date.now();
    if (duration === '2h') {
      bannedUntil = new Date(now + 2 * 60 * 60 * 1000);
    } else if (duration === '3d') {
      bannedUntil = new Date(now + 3 * 24 * 60 * 60 * 1000);
    } else if (duration === '7d') {
      bannedUntil = new Date(now + 7 * 24 * 60 * 60 * 1000);
    } else {
      bannedUntil = null; // 永久封禁
    }

    const defaultReason = '系统判定存在风险，自动封禁。';
    banReason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : defaultReason;

    // 封禁用户时，立即清空其所有活跃会话强制下线
    await runWithWriteRetry('user.banSessions', () => prisma.session.deleteMany({ where: { userId: id } }));
  } else {
    // 解除封禁，清空封禁截止时间与封禁原因
    bannedUntil = null;
    banReason = null;
  }

  const updated = await runWithWriteRetry('user.ban', () =>
    prisma.user.update({
      where: { id },
      data: {
        banned,
        bannedUntil,
        banReason,
      },
      select: {
        id: true,
        role: true,
        banned: true,
        bannedUntil: true,
        banReason: true,
      },
    }),
  );

  return NextResponse.json({ ok: true, user: updated });
}

/**
 * DELETE /api/admin/users/:id → 删除用户
 */
export async function DELETE(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  const { id } = await context.params;

  if (id === admin.id) {
    return NextResponse.json({ ok: false, msg: '不能删除当前登录的管理员自身' }, { status: 400 });
  }

  const targetUser = await prisma.user.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!targetUser) {
    return NextResponse.json({ ok: false, msg: '用户不存在' }, { status: 404 });
  }

  // 事务清理用户评论、会话与用户本身
  await runWithWriteRetry('user.deleteCascade', () =>
    prisma.$transaction([
      prisma.comment.deleteMany({ where: { userId: id } }),
      prisma.session.deleteMany({ where: { userId: id } }),
      prisma.user.delete({ where: { id } }),
    ]),
  );

  return NextResponse.json({ ok: true });
}
