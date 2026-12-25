import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';

type RouteContext = { params: Promise<{ id: string }> };

/** PATCH /api/admin/tags/:id → 重命名（唯一校验；ArticleTag 关联 tag id，改名自动联动文章） */
export async function PATCH(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  let body: { name?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return NextResponse.json({ ok: false, msg: '标签名不能为空' }, { status: 400 });

  const existing = await prisma.tag.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ ok: false, msg: '标签不存在' }, { status: 404 });

  const clash = await prisma.tag.findFirst({ where: { name, NOT: { id } }, select: { id: true } });
  if (clash) return NextResponse.json({ ok: false, msg: `标签 #${name} 已存在` }, { status: 400 });

  const tag = await runWithWriteRetry('tag.update', () =>
    prisma.tag.update({ where: { id }, data: { name } }),
  );
  return NextResponse.json({ ok: true, tag: { id: tag.id, name: tag.name } });
}

/** DELETE /api/admin/tags/:id → 删除标签（级联删 ArticleTag 关联） */
export async function DELETE(request: Request, context: RouteContext) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });

  const { id } = await context.params;
  const existing = await prisma.tag.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ ok: false, msg: '标签不存在' }, { status: 404 });

  await runWithWriteRetry('tag.delete', () => prisma.tag.delete({ where: { id } }));
  return NextResponse.json({ ok: true });
}
