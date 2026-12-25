import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getSessionUser } from '@/lib/auth';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * PATCH /api/user/comments/[id]
 * 编辑当前用户自己发表的评论内容（admin 可编辑任意评论）
 * Body: { content: string }
 */
export async function PATCH(request: Request, context: RouteContext) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, msg: '未登录' }, { status: 401 });
  }

  const { id } = await context.params;
  const comment = await prisma.comment.findUnique({
    where: { id },
  });

  if (!comment) {
    return NextResponse.json({ ok: false, msg: '评论不存在' }, { status: 404 });
  }

  // 校验权限：仅作者本人或管理员可修改
  if (comment.userId !== user.id && user.role !== 'admin') {
    return NextResponse.json({ ok: false, msg: '无权限修改该评论' }, { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as { content?: unknown };
  if (typeof body.content !== 'string' || !body.content.trim()) {
    return NextResponse.json({ ok: false, msg: '评论内容不能为空' }, { status: 400 });
  }

  const trimmedContent = body.content.trim();
  if (trimmedContent.length > 500) {
    return NextResponse.json({ ok: false, msg: '评论内容不能超过 500 字' }, { status: 400 });
  }

  const updatedComment = await runWithWriteRetry('comment.update', () =>
    prisma.comment.update({
      where: { id },
      data: { content: trimmedContent },
    }),
  );

  return NextResponse.json({ ok: true, comment: updatedComment });
}

/**
 * DELETE /api/user/comments/[id]
 * 删除当前用户发表的评论（admin 也可删除）
 */
export async function DELETE(_request: Request, context: RouteContext) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, msg: '未登录' }, { status: 401 });
  }

  const { id } = await context.params;
  const comment = await prisma.comment.findUnique({
    where: { id },
  });

  if (!comment) {
    return NextResponse.json({ ok: false, msg: '评论不存在' }, { status: 404 });
  }

  // 校验权限：仅作者本人或管理员可删除
  if (comment.userId !== user.id && user.role !== 'admin') {
    return NextResponse.json({ ok: false, msg: '无权限删除该评论' }, { status: 403 });
  }

  await runWithWriteRetry('comment.delete', () =>
    prisma.comment.delete({
      where: { id },
    }),
  );

  return NextResponse.json({ ok: true });
}
