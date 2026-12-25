import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSessionUser } from '@/lib/auth';

/** 格式化日期：YYYY-MM-DD HH:mm */
function formatDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * GET /api/user/comments
 * 获取当前登录用户发表的全部评论列表（按时间倒序）
 * 支持可选 query 参数 ?status=all|pub|pending|denied
 */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, msg: '未登录' }, { status: 401 });
  }

  const status = new URL(request.url).searchParams.get('status');
  const where: { userId: string; status?: string } = { userId: user.id };
  if (status && status !== 'all') {
    where.status = status;
  }

  const comments = await prisma.comment.findMany({
    where,
    include: {
      article: {
        select: {
          id: true,
          slug: true,
          title: true,
        },
      },
    },
    orderBy: {
      createdAt: 'desc',
    },
  });

  return NextResponse.json(
    comments.map((comment) => ({
      id: comment.id,
      content: comment.content,
      status: comment.status,
      date: formatDateTime(comment.createdAt),
      article: {
        id: comment.article.id,
        slug: comment.article.slug,
        title: comment.article.title,
      },
    })),
  );
}
