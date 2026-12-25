import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';

const COMMENT_STATUSES = ['pub', 'pending', 'denied'] as const;
type CommentStatus = (typeof COMMENT_STATUSES)[number];

type RouteContext = { params: Promise<{ id: string }> };

/**
 * PATCH /api/admin/comments/:id → 审核：body { status: 'pub'|'pending'|'denied' }
 * 覆盖 通过(approve) / 拒绝(deny) / 恢复(pending|pub)。
 */
export async function PATCH(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  let body: { status?: unknown };
  try {
    body = (await request.json()) as { status?: unknown };
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  if (!COMMENT_STATUSES.includes(body.status as CommentStatus)) {
    return NextResponse.json({ ok: false, msg: '状态值非法' }, { status: 400 });
  }

  const existing = await prisma.comment.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ ok: false, msg: '评论不存在' }, { status: 404 });

  const updated = await runWithWriteRetry('comment.updateStatus', () =>
    prisma.comment.update({
      where: { id },
      data: { status: body.status as CommentStatus },
    }),
  );

  return NextResponse.json({ ok: true, status: updated.status });
}

/** DELETE /api/admin/comments/:id → 删除评论 */
export async function DELETE(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  const existing = await prisma.comment.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ ok: false, msg: '评论不存在' }, { status: 404 });

  await runWithWriteRetry('comment.adminDelete', () => prisma.comment.delete({ where: { id } }));
  return NextResponse.json({ ok: true });
}
