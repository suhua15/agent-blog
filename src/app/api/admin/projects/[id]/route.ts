import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import { ensureTagIds } from '@/lib/site/tags';
import { isValidProjectUrl } from '@/lib/site/projects';

type RouteContext = { params: Promise<{ id: string }> };

/** 解析并清洗标签数组（去空、去重），非法返回 null */
function parseTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names = value.map((tag) => (typeof tag === 'string' ? tag.trim() : '')).filter(Boolean);
  return [...new Set(names)];
}

/** PATCH /api/admin/projects/:id → 更新项目（可选字段；提供 tags 时整体替换） */
export async function PATCH(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  let body: { name?: unknown; slug?: unknown; lang?: unknown; desc?: unknown; url?: unknown; tags?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const existing = await prisma.project.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ ok: false, msg: '项目不存在' }, { status: 404 });

  // 未提供的字段保持 undefined，交给 Prisma 忽略；提供但为空/类型错则拒绝
  let name: string | undefined;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') return NextResponse.json({ ok: false, msg: '项目名称格式错误' }, { status: 400 });
    name = body.name.trim();
    if (!name) return NextResponse.json({ ok: false, msg: '项目名称不能为空' }, { status: 400 });
  }

  let slug: string | undefined;
  if (body.slug !== undefined) {
    if (typeof body.slug !== 'string') return NextResponse.json({ ok: false, msg: 'URL 别名格式错误' }, { status: 400 });
    slug = body.slug.trim();
    if (!slug) return NextResponse.json({ ok: false, msg: 'URL 别名不能为空' }, { status: 400 });
  }

  let lang: string | undefined;
  if (body.lang !== undefined) {
    if (typeof body.lang !== 'string') return NextResponse.json({ ok: false, msg: '语言格式错误' }, { status: 400 });
    lang = body.lang.trim();
  }

  let desc: string | undefined;
  if (body.desc !== undefined) {
    if (typeof body.desc !== 'string') return NextResponse.json({ ok: false, msg: '描述格式错误' }, { status: 400 });
    desc = body.desc.trim();
  }

  let url: string | undefined;
  if (body.url !== undefined) {
    if (typeof body.url !== 'string') return NextResponse.json({ ok: false, msg: '跳转链接格式错误' }, { status: 400 });
    url = body.url.trim();
    if (!isValidProjectUrl(url)) {
      return NextResponse.json({ ok: false, msg: '跳转链接需以 http(s):// 或 / 开头' }, { status: 400 });
    }
  }

  const hasTags = body.tags !== undefined;
  const tags = hasTags ? parseTags(body.tags) : null;
  if (hasTags && tags === null) return NextResponse.json({ ok: false, msg: '标签格式错误' }, { status: 400 });

  if (slug !== undefined) {
    const clash = await prisma.project.findFirst({ where: { slug, NOT: { id } }, select: { id: true } });
    if (clash) return NextResponse.json({ ok: false, msg: 'slug 已存在' }, { status: 400 });
  }

  const tagIds = tags ? await ensureTagIds(tags) : null;
  const project = await runWithWriteRetry('project.update', () =>
    prisma.$transaction(async (tx) => {
      await tx.project.update({ where: { id }, data: { name, slug, lang, desc, url } });
      if (tagIds) {
        await tx.projectTag.deleteMany({ where: { projectId: id } });
        for (const tagId of tagIds) {
          await tx.projectTag.create({ data: { projectId: id, tagId } });
        }
      }
      return tx.project.findUniqueOrThrow({
        where: { id },
        include: { tags: { include: { tag: { select: { id: true, name: true } } } } },
      });
    }),
  );

  return NextResponse.json({
    ok: true,
    project: {
      id: project.id,
      slug: project.slug,
      name: project.name,
      lang: project.lang,
      desc: project.desc,
      url: project.url,
      tags: project.tags.map((relation) => relation.tag),
    },
  });
}

/** DELETE /api/admin/projects/:id → 删除项目（级联删 ProjectTag） */
export async function DELETE(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  const existing = await prisma.project.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ ok: false, msg: '项目不存在' }, { status: 404 });

  await runWithWriteRetry('project.delete', () => prisma.project.delete({ where: { id } }));
  return NextResponse.json({ ok: true });
}
