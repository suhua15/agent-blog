/**
 * 扫描 ask_rag_embedding 里的单个数值参数，按平均 recall@5 排序输出。
 * 用法：pnpm exec tsx eval/rag/scan-param.ts <参数名> <值1> <值2> ...
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { retrieveChunks } from '@/agent/rag/retrieval/retrieveChunks';

const LIMIT = 5;
const SETTING_KEY = 'ask_rag_embedding';
const COURSES = ['browser', 'concurrency'];

interface EvalCase {
  course: string;
  query: string;
  articleSlug: string;
  heading: string;
}

async function main(): Promise<void> {
  const paramName = process.argv[2];
  const values = process.argv.slice(3).map(Number);
  if (paramName === undefined || values.length === 0 || values.some(Number.isNaN)) {
    throw new Error('用法：tsx eval/rag/scan-param.ts <参数名> <值1> <值2> ...');
  }

  const store = new PrismaClient({
    datasourceUrl: `file:${join(process.cwd(), 'eval/rag/eval.db')}`,
  });

  try {
    const chunkRows = await store.articleChunk.findMany({
      select: { id: true, heading: true, article: { select: { slug: true } } },
    });
    const chunkIdsBySection = new Map<string, string[]>();
    for (const row of chunkRows) {
      const key = `${row.article.slug}|${row.heading}`;
      const ids = chunkIdsBySection.get(key) ?? [];
      ids.push(row.id);
      chunkIdsBySection.set(key, ids);
    }

    const cases: Array<EvalCase & { expected: Set<string> }> = [];
    for (const course of COURSES) {
      const text = readFileSync(join(process.cwd(), 'eval/rag/cases', `${course}-keywords.jsonl`), 'utf8');
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '' || trimmed.startsWith('//')) continue;
        const item = JSON.parse(trimmed) as EvalCase;
        const ids = chunkIdsBySection.get(`${item.articleSlug}|${item.heading}`);
        if (ids === undefined) throw new Error(`用例指向的小节不存在：${item.articleSlug} / ${item.heading}`);
        cases.push({ ...item, expected: new Set(ids) });
      }
    }

    const settingRow = await store.setting.findUnique({ where: { key: SETTING_KEY } });
    if (settingRow === null) throw new Error(`缺少 ${SETTING_KEY} 配置`);
    const originalValue = settingRow.value;
    const baseConfig = JSON.parse(originalValue) as Record<string, unknown>;

    console.log(`扫描 ${paramName}，${cases.length} 条用例\n`);
    const rows: Array<{ value: number; browserRecall: number; concurrencyRecall: number; averageRecall: number }> = [];

    try {
      for (const value of values) {
        const config = { ...baseConfig, [paramName]: value };
        await store.setting.update({ where: { key: SETTING_KEY }, data: { value: JSON.stringify(config) } });

        const scores: Record<string, number> = {};
        for (const course of COURSES) {
          const subset = cases.filter((item) => item.course === course);
          let recallSum = 0;
          for (const item of subset) {
            const result = await retrieveChunks(
              { query: item.query, limit: LIMIT, excludeArticleId: null },
              { store },
              { includeHits: true },
            );
            const ranks: number[] = [];
            (result.hits ?? []).forEach((hit, index) => {
              if (item.expected.has(hit.chunk.id)) ranks.push(index + 1);
            });
            recallSum += ranks.length / item.expected.size;
          }
          scores[course] = recallSum / subset.length;
        }

        rows.push({
          value,
          browserRecall: scores.browser,
          concurrencyRecall: scores.concurrency,
          averageRecall: (scores.browser + scores.concurrency) / 2,
        });
        console.log(
          `${paramName}=${value}  browser ${scores.browser.toFixed(3)}  concurrency ${scores.concurrency.toFixed(3)}`,
        );
      }
    } finally {
      await store.setting.update({ where: { key: SETTING_KEY }, data: { value: originalValue } });
    }

    console.log(`\n=== 按平均 recall@5 排序（${paramName}） ===`);
    for (const row of [...rows].sort((left, right) => right.averageRecall - left.averageRecall)) {
      console.log(
        `  ${row.value}  →  browser ${row.browserRecall.toFixed(3)}  ` +
          `concurrency ${row.concurrencyRecall.toFixed(3)}  avg ${row.averageRecall.toFixed(4)}`,
      );
    }
  } finally {
    await store.$disconnect();
  }
}

void main();
