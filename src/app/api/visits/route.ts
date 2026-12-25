import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';

const MAX_PATH_LENGTH = 255; // 防止恶意超长路径刷库

/**
 * POST /api/visits → 记录一次页面浏览（公开 beacon，无鉴权）
 * 前台 VisitTracker 每次页面导航 fire-and-forget 上报 { path }，用于仪表盘真实访问统计。
 * 校验：path 为 string、以 / 开头、长度 ≤ 255；入库 createdAt 自动生成。
 */
export async function POST(request: Request) {
  let body: { path?: unknown };
  try {
    body = (await request.json()) as { path?: unknown };
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const path = typeof body.path === 'string' ? body.path.trim() : '';
  if (!path || !path.startsWith('/')) {
    return NextResponse.json({ ok: false, msg: 'path 非法' }, { status: 400 });
  }
  if (path.length > MAX_PATH_LENGTH) {
    return NextResponse.json({ ok: false, msg: 'path 过长' }, { status: 400 });
  }

  await runWithWriteRetry('visit.create', () => prisma.visit.create({ data: { path } }));
  return NextResponse.json({ ok: true });
}
