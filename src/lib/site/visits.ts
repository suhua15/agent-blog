import { prisma } from '@/lib/prisma';

/** 各路径的累计浏览量（Visit 表 groupBy），返回 Map<path, count> —— 后台文章浏览量 / 最热文章共用 */

export async function getViewsByPath(): Promise<Map<string, number>> {
  const rows = await prisma.visit.groupBy({
    by: ['path'],
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.path, row._count._all]));
}
