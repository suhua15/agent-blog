/**
 * 导出评测用的小节样本：按 sha256(sectionKey) 稳定抽样，写到 eval/rag/sections.json。
 * 用法：pnpm exec tsx eval/rag/export-sections.ts [每课数量]
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';

const PER_COURSE = Number(process.argv[2] ?? 50);
const TEXT_PREVIEW_CHARS = 2000;

interface SectionSample {
  sectionKey: string;
  course: string;
  articleId: string;
  articleTitle: string;
  heading: string;
  chunkIds: string[];
  text: string;
}

async function main(): Promise<void> {
  const store = new PrismaClient({
    datasourceUrl: `file:${join(process.cwd(), 'eval/rag/eval.db')}`,
  });

  try {
    const rows = await store.articleChunk.findMany({
      orderBy: [{ articleId: 'asc' }, { ordinal: 'asc' }],
      select: {
        id: true,
        articleId: true,
        heading: true,
        text: true,
        article: { select: { slug: true, title: true } },
      },
    });

    // 期望单元是「小节」：同一 (articleId, heading) 的全部块
    const groups = new Map<
      string,
      {
        course: string;
        articleId: string;
        articleTitle: string;
        heading: string;
        chunkIds: string[];
        text: string;
      }
    >();

    for (const row of rows) {
      if (row.heading === '文首') continue;
      const key = `${row.articleId}|${row.heading}`;
      const group = groups.get(key) ?? {
        course: row.article.slug.startsWith('eval-browser-') ? 'browser' : 'concurrency',
        articleId: row.articleId,
        articleTitle: row.article.title,
        heading: row.heading,
        chunkIds: [],
        text: '',
      };
      group.chunkIds.push(row.id);
      group.text += `${row.text}\n\n`;
      groups.set(key, group);
    }

    const samples: SectionSample[] = [];
    for (const course of ['browser', 'concurrency']) {
      const pool = [...groups.entries()]
        .map(([key, group]) => ({ key, group, order: createHash('sha256').update(key).digest('hex') }))
        .filter(({ group }) => group.course === course)
        .sort((left, right) => left.order.localeCompare(right.order))
        .slice(0, PER_COURSE);

      for (const { key, group } of pool) {
        samples.push({
          sectionKey: key,
          course: group.course,
          articleId: group.articleId,
          articleTitle: group.articleTitle,
          heading: group.heading,
          chunkIds: group.chunkIds,
          text: group.text.slice(0, TEXT_PREVIEW_CHARS),
        });
      }
    }

    const outPath = join(process.cwd(), 'eval/rag/sections.json');
    writeFileSync(outPath, JSON.stringify(samples, null, 2));
    console.log(`导出 ${samples.length} 个小节 → ${outPath}`);
    for (const course of ['browser', 'concurrency']) {
      console.log(`  ${course}: ${samples.filter((item) => item.course === course).length}`);
    }
  } finally {
    await store.$disconnect();
  }
}

void main();
