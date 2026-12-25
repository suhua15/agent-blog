import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';

/** YYYY-MM-DD HH:mm */
function formatDateTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

/** GET /api/admin/comments → 全部评论（含用户与所属文章），按时间倒序。proxy + 内部 admin 双重校验 */
export async function GET(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const status = new URL(request.url).searchParams.get('status');
  const where = status ? { status } : undefined;

  const comments = await prisma.comment.findMany({
    where,
    include: {
      user: { select: { name: true, email: true } },
      article: { select: { slug: true, title: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  return NextResponse.json(
    comments.map((c) => ({
      id: c.id,
      userName: c.user.name,
      userEmail: c.user.email,
      content: c.content,
      status: c.status,
      date: formatDateTime(c.createdAt),
      article: { slug: c.article.slug, title: c.article.title },
    })),
  );
}
