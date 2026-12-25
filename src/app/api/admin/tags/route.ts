import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import { formatDate } from '@/lib/utils/format';

/** GET /api/admin/tags → 标签列表（含文章数与最近使用日期），按文章数倒序 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const tags = await prisma.tag.findMany({
    include: {
      _count: { select: { articles: true } },
      articles: {
        select: { article: { select: { updatedAt: true } } },
        orderBy: { article: { updatedAt: 'desc' } },
        take: 1,
      },
    },
    orderBy: { articles: { _count: 'desc' } },
  });

  return NextResponse.json(
    tags.map((t) => ({
      id: t.id,
      name: t.name,
      count: t._count.articles,
      recent: t.articles[0] ? formatDate(t.articles[0].article.updatedAt) : null,
      createdAt: formatDate(t.createdAt),
    })),
  );
}

/** POST /api/admin/tags → 新建标签（name 必填且唯一） */
export async function POST(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  let body: { name?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return NextResponse.json({ ok: false, msg: '标签名不能为空' }, { status: 400 });

  const exists = await prisma.tag.findUnique({ where: { name }, select: { id: true } });
  if (exists) return NextResponse.json({ ok: false, msg: `标签 #${name} 已存在` }, { status: 400 });

  const tag = await runWithWriteRetry('tag.create', () => prisma.tag.create({ data: { name } }));
  return NextResponse.json(
    { ok: true, tag: { id: tag.id, name: tag.name, count: 0, recent: null, createdAt: formatDate(tag.createdAt) } },
    { status: 201 },
  );
}
