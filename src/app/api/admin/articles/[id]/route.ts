import { after, NextResponse } from 'next/server';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { reindexArticle } from '@/agent/rag/indexing/indexArticle';
import { deleteFtsByArticle, ensureRagFtsSchema } from '@/agent/rag/indexing/ftsSchema';
import { getAdminUser } from '@/lib/auth';
import { ensureTagIds } from '@/lib/site/tags';
import { isPlaceholderSlug } from '@/lib/site/slug';
import { formatDateTime } from '@/lib/utils/format';

type RouteContext = { params: Promise<{ id: string }> };

function parseTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names = value.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean);
  return [...new Set(names)];
}

/** GET /api/admin/articles/:id → 单篇全文（含 content 与标签，编辑器载入用） */
export async function GET(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  const article = await prisma.article.findUnique({
    where: { id },
    include: { tags: { include: { tag: { select: { id: true, name: true } } } } },
  });
  if (!article) return NextResponse.json({ ok: false, msg: '文章不存在' }, { status: 404 });

  return NextResponse.json({
    id: article.id,
    slug: article.slug,
    title: article.title,
    content: article.content,
    draftContent: article.draftContent,
    draftTitle: article.draftTitle,
    hasDraft:
      (!!article.draftContent && article.draftContent !== article.content) ||
      (!!article.draftTitle && article.draftTitle !== article.title),
    published: article.published,
    createdAt: formatDateTime(article.createdAt),
    updatedAt: formatDateTime(article.updatedAt),
    tags: article.tags.map(({ tag }) => tag.name),
  });
}

/** PATCH /api/admin/articles/:id → 更新文章（可选字段；提供 tags 时整体替换） */
export async function PATCH(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  let body: {
    title?: unknown;
    slug?: unknown;
    content?: unknown;
    draftContent?: unknown;
    draftTitle?: unknown;
    clearDraft?: unknown;
    published?: unknown;
    tags?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const existing = await prisma.article.findUnique({
    where: { id },
    select: { id: true, published: true, title: true, content: true, slug: true },
  });
  if (!existing) return NextResponse.json({ ok: false, msg: '文章不存在' }, { status: 404 });

  const data: Prisma.ArticleUpdateInput = {};
  // 已发布文章的标题只许随「更新发布」改写；草稿保存请写 draftTitle
  if (body.title !== undefined && existing.published && body.published !== true) {
    return NextResponse.json(
      { ok: false, msg: '已发布文章的标题只能通过「更新发布」改写（草稿保存请写 draftTitle）' },
      { status: 400 },
    );
  }
  if (body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) return NextResponse.json({ ok: false, msg: '标题不能为空' }, { status: 400 });
    data.title = title;
    // 未发布文章的 title 就是当前标题，草稿标题不再需要
    data.draftTitle = null;
  }
  if (body.draftTitle !== undefined) {
    data.draftTitle = typeof body.draftTitle === 'string' ? body.draftTitle : null;
  }
  if (body.slug !== undefined) {
    const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
    if (!slug) return NextResponse.json({ ok: false, msg: 'slug 不能为空' }, { status: 400 });
    const clash = await prisma.article.findFirst({ where: { slug, NOT: { id } }, select: { id: true } });
    if (clash) return NextResponse.json({ ok: false, msg: 'slug 已存在' }, { status: 400 });
    data.slug = slug;
  }
  if (body.content !== undefined) data.content = typeof body.content === 'string' ? body.content : '';
  if (body.draftContent !== undefined) {
    data.draftContent = typeof body.draftContent === 'string' ? body.draftContent : null;
  }
  if (body.clearDraft === true) {
    data.draftContent = null;
    data.draftTitle = null;
  }
  if (body.published !== undefined) data.published = body.published === true;

  // 发布按「最终 slug」判：请求可能只带 published，占位 slug 还躺在库里（老草稿就是这么来的）
  if (body.published === true) {
    const nextSlug = (typeof body.slug === 'string' ? body.slug.trim() : '') || existing.slug;
    if (isPlaceholderSlug(nextSlug)) {
      return NextResponse.json(
        { ok: false, msg: '发布必须填写 URL 别名 slug（draft- 是系统占位前缀）' },
        { status: 400 },
      );
    }
    // 发布即提升：标题随本次请求的 title 落库，草稿标题不再保留
    data.draftTitle = null;
  }

  // 已发布文章的正文只许通过「更新发布」（同一个请求里 published: true）改写；
  // 草稿保存若带着 content 过来，就是把未发布内容直接推上线（2026-10-30 实测踩到）
  if (body.content !== undefined && existing.published && body.published !== true) {
    return NextResponse.json(
      { ok: false, msg: '已发布文章的正文只能通过「更新发布」改写（草稿保存不允许写 content）' },
      { status: 400 },
    );
  }

  const tags = body.tags !== undefined ? parseTags(body.tags) : null;
  if (tags === null && body.tags !== undefined) {
    return NextResponse.json({ ok: false, msg: '标签格式错误' }, { status: 400 });
  }
  // SQLite 不支持 ArticleTag.createMany，改用单次 update 的嵌套 deleteMany + create
  if (tags) {
    const tagIds = await ensureTagIds(tags);
    data.tags = { deleteMany: {}, create: tagIds.map((tagId) => ({ tagId })) };
  }

  const nextTitle = typeof body.title === 'string' ? body.title.trim() : existing.title;
  const nextContent =
    body.content !== undefined
      ? typeof body.content === 'string'
        ? body.content
        : ''
      : existing.content;
  const nextPublished = body.published !== undefined ? body.published === true : existing.published;
  const indexChanged =
    nextTitle !== existing.title ||
    nextContent !== existing.content ||
    nextPublished !== existing.published;

  if (indexChanged) await ensureRagFtsSchema(prisma);

  const updated = await runWithWriteRetry('article.update', () =>
    indexChanged
      ? prisma.$transaction(async (tx) => {
          const row = await tx.article.update({
            where: { id },
            data: {
              ...data,
              ragIndexBuildHash: null,
              chunks: { deleteMany: {} },
            },
          });
          await deleteFtsByArticle(tx, id);
          return row;
        })
      : prisma.article.update({ where: { id }, data }),
  );

  if (indexChanged && nextPublished) {
    after(async () => {
      try {
        await reindexArticle(id, { store: prisma });
      } catch (error) {
        console.error('[RAG] 更新文章重建失败:', error);
      }
    });
  }

  return NextResponse.json({
    ok: true,
    article: {
      id: updated.id,
      slug: updated.slug,
      title: updated.title,
      published: updated.published,
      draftContent: updated.draftContent,
    },
  });
}

/** DELETE /api/admin/articles/:id → 删除文章（级联删 ArticleTag/Comment） */
export async function DELETE(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  const existing = await prisma.article.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ ok: false, msg: '文章不存在' }, { status: 404 });

  await ensureRagFtsSchema(prisma);
  await runWithWriteRetry('article.delete', () =>
    prisma.$transaction(async (tx) => {
      await deleteFtsByArticle(tx, id);
      await tx.article.delete({ where: { id } });
    }),
  );
  return NextResponse.json({ ok: true });
}
