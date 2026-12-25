import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getSessionUser } from '@/lib/auth';
import { getSiteSettings } from '@/lib/site/settings';

const MAX_COMMENT_LENGTH = 500; // 单条 ≤500 字（设计 §6.3）

/**
 * GET /api/comments?articleId=xxx → 返回该文章的评论（denied 不返回）
 * 若全站评论总开关关闭，则返回空数组并携带 X-Comments-Global-Enabled: false 响应头
 */
export async function GET(request: Request) {
  const settings = await getSiteSettings();
  const headers = {
    'X-Comments-Global-Enabled': String(settings.commentsGlobalEnabled),
    'X-Comments-Allow-New': String(settings.allowNewComments),
  };

  // 全站评论总开关关闭时，不返回任何已有评论
  if (!settings.commentsGlobalEnabled) {
    return NextResponse.json([], { headers });
  }

  const articleId = new URL(request.url).searchParams.get('articleId');
  if (!articleId) return NextResponse.json({ error: '缺少 articleId' }, { status: 400, headers });

  const comments = await prisma.comment.findMany({
    where: { articleId, status: { not: 'denied' } },
    include: { user: { select: { name: true } } },
    orderBy: { createdAt: 'desc' },
  });

  return NextResponse.json(
    comments.map((c) => ({
      id: c.id,
      userName: c.user.name,
      content: c.content,
      status: c.status,
      date: c.createdAt.toISOString().slice(0, 10),
    })),
    { headers },
  );
}

/**
 * POST /api/comments → 发表评论（需登录，P3）
 * 校验：全站评论总开关、允许新评论开关、articleId 必填且文章存在；内容非空、≤500 字。
 * 新评论 status=pending，人工审核后 pub/denied（设计 §4.2 状态机）。
 */
export async function POST(request: Request) {
  const settings = await getSiteSettings();

  // 1. 全站评论总开关校验
  if (!settings.commentsGlobalEnabled) {
    return NextResponse.json({ ok: false, msg: '全站评论功能已关闭' }, { status: 403 });
  }

  // 2. 允许发表新评论开关校验
  if (!settings.allowNewComments) {
    return NextResponse.json({ ok: false, msg: '当前文章已关闭新评论发表' }, { status: 403 });
  }

  const user = await getSessionUser();
  if (!user) return NextResponse.json({ ok: false, msg: '请先登录后再评论' }, { status: 401 });

  let body: { articleId?: unknown; content?: unknown };
  try {
    body = (await request.json()) as { articleId?: unknown; content?: unknown };
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const articleId = typeof body.articleId === 'string' ? body.articleId.trim() : '';
  const content = typeof body.content === 'string' ? body.content.trim() : '';

  if (!articleId) return NextResponse.json({ ok: false, msg: '缺少 articleId' }, { status: 400 });
  if (!content) return NextResponse.json({ ok: false, msg: '评论内容不能为空' }, { status: 400 });
  if (content.length > MAX_COMMENT_LENGTH) {
    return NextResponse.json({ ok: false, msg: `评论过长（限 ${MAX_COMMENT_LENGTH} 字）` }, { status: 400 });
  }

  const article = await prisma.article.findUnique({ where: { id: articleId }, select: { id: true } });
  if (!article) return NextResponse.json({ ok: false, msg: '文章不存在' }, { status: 404 });

  const created = await runWithWriteRetry('comment.create', () =>
    prisma.comment.create({
      data: { articleId, userId: user.id, content, status: 'pending' },
      include: { user: { select: { name: true } } },
    }),
  );

  return NextResponse.json(
    {
      ok: true,
      comment: {
        id: created.id,
        userName: created.user.name,
        content: created.content,
        status: created.status,
        date: created.createdAt.toISOString().slice(0, 10),
      },
    },
    { status: 201 },
  );
}
