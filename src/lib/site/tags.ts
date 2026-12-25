import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';

/** 按名字确保标签存在（幂等 upsert），返回其 id 列表（保持顺序） */
export async function ensureTagIds(names: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const name of names) {
    const tag = await runWithWriteRetry('tag.ensure', () =>
      prisma.tag.upsert({ where: { name }, update: {}, create: { name } }),
    );
    ids.push(tag.id);
  }
  return ids;
}
