import type { Stat } from '@/types';

/** 首页统计条计数：已发布文章数、项目数（与仪表盘同口径） */
export interface HomeCounts {
  publishedArticles: number;
  projects: number;
}

/** 从 codingSince 到 today 的完整年数：按周年向下取整，非法或未来日期记 0 */
export function yearsSince(codingSince: string, today: Date): number {
  const start = new Date(`${codingSince}T00:00:00`);
  if (Number.isNaN(start.getTime())) return 0;

  let years = today.getFullYear() - start.getFullYear();
  const monthDelta = today.getMonth() - start.getMonth();
  if (monthDelta < 0 || (monthDelta === 0 && today.getDate() < start.getDate())) years -= 1;
  return Math.max(0, years);
}

/** 首页统计条：年限恒定展示；文章数 / 项目数为 0 时整项不出现 */
export function buildHomeStats(counts: HomeCounts, codingSince: string, today: Date): Stat[] {
  const stats: Stat[] = [{ num: yearsSince(codingSince, today), suffix: '+', label: 'years_coding' }];
  if (counts.publishedArticles > 0) {
    stats.push({ num: counts.publishedArticles, suffix: '', label: 'posts_written' });
  }
  if (counts.projects > 0) {
    stats.push({ num: counts.projects, suffix: '', label: 'project_written' });
  }
  return stats;
}
