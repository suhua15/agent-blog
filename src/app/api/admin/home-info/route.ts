import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import { HOME_INFO_KEY, getHomeInfo } from '@/lib/site/homeInfo';
import { sanitizeHomeInfo } from '@/types/home';

/** GET /api/admin/home-info → 首页配置 + 统计条计数（proxy 已挡一层，这里再验一次 admin） */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  const { info, counts } = await getHomeInfo();
  return NextResponse.json({ info, counts });
}

/** PUT /api/admin/home-info → 清洗后保存首页配置，回传落库后的值 */
export async function PUT(request: Request) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const info = sanitizeHomeInfo(body);
  const value = JSON.stringify(info);

  await runWithWriteRetry('home-info.save', () =>
    prisma.setting.upsert({
      where: { key: HOME_INFO_KEY },
      update: { value },
      create: { key: HOME_INFO_KEY, value },
    }),
  );

  return NextResponse.json({ ok: true, info });
}
