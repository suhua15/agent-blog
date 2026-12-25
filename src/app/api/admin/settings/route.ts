import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import { DEFAULT_SITE_SETTINGS, sanitizeSiteSettings, type SiteSettings } from '@/types/settings';

const SETTINGS_KEY = 'site_settings';

/** GET /api/admin/settings → 获取站点设置（若未初始化则返回默认值） */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
  }

  const record = await prisma.setting.findUnique({
    where: { key: SETTINGS_KEY },
  });

  if (!record) {
    return NextResponse.json(DEFAULT_SITE_SETTINGS);
  }

  try {
    const parsed = JSON.parse(record.value) as unknown;
    const settings = sanitizeSiteSettings(parsed);
    return NextResponse.json(settings);
  } catch {
    return NextResponse.json(DEFAULT_SITE_SETTINGS);
  }
}

/** PUT /api/admin/settings → 保存站点设置 */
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

  const sanitized: SiteSettings = sanitizeSiteSettings(body);
  const value = JSON.stringify(sanitized);

  await runWithWriteRetry('settings.save', () =>
    prisma.setting.upsert({
      where: { key: SETTINGS_KEY },
      update: { value },
      create: { key: SETTINGS_KEY, value },
    }),
  );

  return NextResponse.json({ ok: true, settings: sanitized });
}
