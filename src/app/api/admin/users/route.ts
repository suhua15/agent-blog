import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/utils/format';

/**
 * GET /api/admin/users → 用户列表（含评论数、最近活跃、封禁信息）
 * proxy + 内部 getAdminUser() 双重校验
 */
export async function GET(request: Request) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get('status'); // 'active' | 'banned'

  const where: { banned?: boolean; role?: { not: string } } = { role: { not: 'guest' } };
  if (status === 'banned') {
    where.banned = true;
  } else if (status === 'active') {
    where.banned = false;
  }

  const users = await prisma.user.findMany({
    where,
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      banned: true,
      bannedUntil: true,
      banReason: true,
      createdAt: true,
      _count: {
        select: { comments: true },
      },
      sessions: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { createdAt: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return NextResponse.json(
    users.map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      banned: user.banned,
      bannedUntil: user.bannedUntil ? formatDateTime(user.bannedUntil) : null,
      banReason: user.banReason,
      commentsCount: user._count.comments,
      createdAt: formatDate(user.createdAt),
      lastActive: user.sessions[0] ? formatDateTime(user.sessions[0].createdAt) : null,
      isSelf: user.id === admin.id,
    })),
  );
}
