import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import { ensureTagIds } from '@/lib/site/tags';
import { isValidProjectUrl } from '@/lib/site/projects';
import { formatDate } from '@/lib/utils/format';

/** 解析并清洗标签数组（去空、去重），非法返回 null */
function parseTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names = value.map((tag) => (typeof tag === 'string' ? tag.trim() : '')).filter(Boolean);
  return [...new Set(names)];
}

/** GET /api/admin/projects → 项目列表（含标签），按创建时间倒序 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const projects = await prisma.project.findMany({
    include: { tags: { include: { tag: { select: { id: true, name: true } } } } },
    orderBy: { createdAt: 'desc' },
  });

  return NextResponse.json(
    projects.map((project) => ({
      id: project.id,
      slug: project.slug,
      name: project.name,
      lang: project.lang,
      desc: project.desc,
      url: project.url,
      tags: project.tags.map((relation) => relation.tag),
      createdAt: formatDate(project.createdAt),
    })),
  );
}

/** POST /api/admin/projects → 创建项目（name/slug 必填且 slug 唯一；标签自动建） */
export async function POST(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  let body: { name?: unknown; slug?: unknown; lang?: unknown; desc?: unknown; url?: unknown; tags?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
  const lang = typeof body.lang === 'string' ? body.lang.trim() : '';
  const desc = typeof body.desc === 'string' ? body.desc.trim() : '';
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  const tags = parseTags(body.tags ?? []);

  if (!name) return NextResponse.json({ ok: false, msg: '项目名称不能为空' }, { status: 400 });
  if (!slug) return NextResponse.json({ ok: false, msg: 'URL 别名不能为空' }, { status: 400 });
  if (!isValidProjectUrl(url)) {
    return NextResponse.json({ ok: false, msg: '跳转链接需以 http(s):// 或 / 开头' }, { status: 400 });
  }
  if (tags === null) return NextResponse.json({ ok: false, msg: '标签格式错误' }, { status: 400 });

  const exists = await prisma.project.findUnique({ where: { slug }, select: { id: true } });
  if (exists) return NextResponse.json({ ok: false, msg: 'slug 已存在' }, { status: 400 });

  const tagIds = await ensureTagIds(tags);
  const project = await runWithWriteRetry('project.create', () =>
    prisma.project.create({
      data: {
        slug,
        name,
        lang,
        desc,
        url,
        tags: { create: tagIds.map((tagId) => ({ tagId })) },
      },
      include: { tags: { include: { tag: { select: { id: true, name: true } } } } },
    }),
  );

  return NextResponse.json(
    {
      ok: true,
      project: {
        id: project.id,
        slug: project.slug,
        name: project.name,
        lang: project.lang,
        desc: project.desc,
        url: project.url,
        tags: project.tags.map((relation) => relation.tag),
        createdAt: formatDate(project.createdAt),
      },
    },
    { status: 201 },
  );
}
