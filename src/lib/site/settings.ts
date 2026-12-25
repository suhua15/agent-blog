import { prisma } from '@/lib/prisma';
import { DEFAULT_SITE_SETTINGS, sanitizeSiteSettings, type SiteSettings } from '@/types/settings';

const SETTINGS_KEY = 'site_settings';

/** 获取站点全局配置（带安全默认值兜底） */
export async function getSiteSettings(): Promise<SiteSettings> {
  try {
    const record = await prisma.setting.findUnique({
      where: { key: SETTINGS_KEY },
    });

    if (!record) {
      return DEFAULT_SITE_SETTINGS;
    }

    const parsed = JSON.parse(record.value) as unknown;
    return sanitizeSiteSettings(parsed);
  } catch {
    return DEFAULT_SITE_SETTINGS;
  }
}
