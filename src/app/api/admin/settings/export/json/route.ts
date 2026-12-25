import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';

/** GET /api/admin/settings/export/json → 导出全站 JSON 备份数据 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  // 聚合查询全站核心业务数据
  const [articles, tags, comments, projects, settings, users] = await Promise.all([
    prisma.article.findMany({
      include: {
        tags: { select: { tag: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.tag.findMany({
      orderBy: { name: 'asc' },
    }),
    prisma.comment.findMany({
      include: {
        user: { select: { id: true, name: true, email: true } },
        article: { select: { id: true, slug: true, title: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.project.findMany({
      include: {
        tags: { select: { tag: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.setting.findMany(),
    prisma.user.findMany({
      where: { role: { not: 'guest' } },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        banned: true,
        bannedUntil: true,
        banReason: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const formattedArticles = articles.map((article) => ({
    id: article.id,
    slug: article.slug,
    title: article.title,
    content: article.content,
    published: article.published,
    createdAt: article.createdAt,
    updatedAt: article.updatedAt,
    tags: article.tags.map((relation) => relation.tag.name),
  }));

  const formattedProjects = projects.map((project) => ({
    id: project.id,
    slug: project.slug,
    name: project.name,
    lang: project.lang,
    desc: project.desc,
    url: project.url,
    createdAt: project.createdAt,
    tags: project.tags.map((relation) => relation.tag.name),
  }));

  const backupData = {
    meta: {
      version: '1.0',
      generator: 'suhua.site backup system',
      exportedAt: new Date().toISOString(),
    },
    siteSettings: settings.reduce<Record<string, unknown>>((acc, curr) => {
      try {
        acc[curr.key] = JSON.parse(curr.value);
      } catch {
        acc[curr.key] = curr.value;
      }
      return acc;
    }, {}),
    articles: formattedArticles,
    projects: formattedProjects,
    tags: tags.map((tag) => ({ id: tag.id, name: tag.name, createdAt: tag.createdAt })),
    comments: comments.map((comment) => ({
      id: comment.id,
      articleSlug: comment.article.slug,
      articleTitle: comment.article.title,
      authorName: comment.user.name,
      authorEmail: comment.user.email,
      content: comment.content,
      status: comment.status,
      createdAt: comment.createdAt,
    })),
    users,
  };

  const jsonString = JSON.stringify(backupData, null, 2);
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const filename = `agent-blog-backup-${dateStr}.json`;

  return new NextResponse(jsonString, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
