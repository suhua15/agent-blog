import { after, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { reindexArticle } from '@/agent/rag/indexing/indexArticle';
import { deleteFtsByArticle, ensureRagFtsSchema } from '@/agent/rag/indexing/ftsSchema';
import { getAdminUser } from '@/lib/auth';
import { ensureTagIds } from '@/lib/site/tags';
import { isPlaceholderSlug, makePlaceholderSlug } from '@/lib/site/slug';
import { formatDate } from '@/lib/utils/format';
import { getViewsByPath } from '@/lib/site/visits';

/** 解析并清洗标签数组（去空、去重），非法返回 null */
function parseTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names = value.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean);
  return [...new Set(names)];
}

/** GET /api/admin/articles → 文章列表（含草稿，?status=all|pub|draft），按创建时间倒序 */
export async function GET(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const status = new URL(request.url).searchParams.get('status');
  const where = status === 'pub' ? { published: true } : status === 'draft' ? { published: false } : undefined;

  const articles = await prisma.article.findMany({
    where,
    include: { tags: { include: { tag: { select: { id: true, name: true } } } } },
    orderBy: { createdAt: 'desc' },
  });

  const viewsByPath = await getViewsByPath();

  return NextResponse.json(
    articles.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      published: p.published,
      createdAt: formatDate(p.createdAt),
      updatedAt: formatDate(p.updatedAt),
      views: viewsByPath.get(`/articles/${p.slug}`) ?? 0,
      tags: p.tags.map(({ tag }) => ({ id: tag.id, name: tag.name })),
    })),
  );
}

/** POST /api/admin/articles → 创建文章（title/slug 必填且 slug 唯一；标签自动建） */
export async function POST(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  let body: { title?: unknown; slug?: unknown; content?: unknown; published?: unknown; tags?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
  const content = typeof body.content === 'string' ? body.content : '';
  const draftContent = typeof (body as { draftContent?: unknown }).draftContent === 'string' ? ((body as { draftContent?: string }).draftContent ?? null) : null;
  const published = body.published === true;
  const tags = parseTags(body.tags);

  // 标题和 slug 兜底（策略 A 自动保存草稿支持）；发布时占位 slug 一律不认
  const finalTitle = title || '无标题草稿';
  const finalSlug = slug || makePlaceholderSlug();
  if (published && isPlaceholderSlug(finalSlug)) {
    return NextResponse.json({ ok: false, msg: '发布必须填写 URL 别名 slug（draft- 是系统占位前缀）' }, { status: 400 });
  }
  if (tags === null) return NextResponse.json({ ok: false, msg: '标签格式错误' }, { status: 400 });

  const exists = await prisma.article.findUnique({ where: { slug: finalSlug }, select: { id: true } });
  if (exists) return NextResponse.json({ ok: false, msg: 'slug 已存在' }, { status: 400 });

  const tagIds = await ensureTagIds(tags);
  const article = await runWithWriteRetry('article.create', () =>
    prisma.article.create({
      data: {
        title: finalTitle,
        slug: finalSlug,
        content,
        draftContent,
        published,
        tags: { create: tagIds.map((tagId) => ({ tagId })) },
      },
      include: { tags: { include: { tag: { select: { id: true, name: true } } } } },
    }),
  );

  if (published) {
    after(async () => {
      try {
        await reindexArticle(article.id, { store: prisma });
      } catch (error) {
        console.error('[RAG] 新建文章重建失败:', error);
      }
    });
  }

  return NextResponse.json(
    {
      ok: true,
      article: {
        id: article.id,
        slug: article.slug,
        title: article.title,
        published: article.published,
        tags: article.tags.map(({ tag }) => ({ id: tag.id, name: tag.name })),
      },
    },
    { status: 201 },
  );
}

/** DELETE /api/admin/articles → 批量删除（body: { ids: string[] }；同一事务内清 FTS 与文章） */
export async function DELETE(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  let body: { ids?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    : [];
  if (ids.length === 0) return NextResponse.json({ ok: false, msg: '请选择要删除的文章' }, { status: 400 });

  await ensureRagFtsSchema(prisma);
  const count = await runWithWriteRetry('article.deleteMany', () =>
    prisma.$transaction(async (tx) => {
      for (const id of ids) await deleteFtsByArticle(tx, id);
      const result = await tx.article.deleteMany({ where: { id: { in: ids } } });
      return result.count;
    }),
  );

  return NextResponse.json({ ok: true, count });
}
