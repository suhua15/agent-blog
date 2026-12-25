import { prisma } from '@/lib/prisma';
import { DEFAULT_HOME_INFO, sanitizeHomeInfo, type HomeInfo } from '@/types/home';
import type { HomeCounts } from './homeStats';

/** `Setting` 表里首页配置的键名（后台写入与前台读取共用） */
export const HOME_INFO_KEY = 'home_info';

/** 首页数据：可配置信息 + 统计条计数 */
export interface HomeInfoBundle {
  info: HomeInfo;
  counts: HomeCounts;
}

/** 一次取齐首页所需：配置（无记录 / 坏 JSON 回落默认值）+ 已发布文章数 + 项目数 */
export async function getHomeInfo(): Promise<HomeInfoBundle> {
  const [setting, publishedArticles, projects] = await Promise.all([
    prisma.setting.findUnique({ where: { key: HOME_INFO_KEY } }),
    prisma.article.count({ where: { published: true } }),
    prisma.project.count(),
  ]);

  let info = DEFAULT_HOME_INFO;
  if (setting) {
    try {
      info = sanitizeHomeInfo(JSON.parse(setting.value));
    } catch {
      info = DEFAULT_HOME_INFO;
    }
  }

  return { info, counts: { publishedArticles, projects } };
}
