/**
 * 扫描向量 / 关键词权重组合，按平均 recall@5 排序输出。
 * 用法：pnpm exec tsx eval/rag/scan-weights.ts [--questions|--freq]
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { retrieveChunks } from '@/agent/rag/retrieval/retrieveChunks';

const LIMIT = 5;
const SETTING_KEY = 'ask_rag_embedding';
const WEIGHT_STEPS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const COURSES = ['browser', 'concurrency'];

interface EvalCase {
  course: string;
  query: string;
  articleSlug: string;
  heading: string;
}

interface WeightRow {
  vector: number;
  keyword: number;
  browserRecall: number;
  browserMrr: number;
  concurrencyRecall: number;
  concurrencyMrr: number;
  averageRecall: number;
}

async function main(): Promise<void> {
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

    const suffix = process.argv.includes('--questions')
      ? ''
      : process.argv.includes('--freq')
        ? '-freq'
        : '-keywords';

    const cases: Array<EvalCase & { expected: Set<string> }> = [];
    for (const course of COURSES) {
      const text = readFileSync(join(process.cwd(), 'eval/rag/cases', `${course}${suffix}.jsonl`), 'utf8');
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

    const rows: WeightRow[] = [];
    try {
      for (const vector of WEIGHT_STEPS) {
        const keyword = Number((1 - vector).toFixed(1));
        const config = { ...baseConfig, vectorWeight: vector, keywordWeight: keyword };
        await store.setting.update({ where: { key: SETTING_KEY }, data: { value: JSON.stringify(config) } });

        const scores: Record<string, { recall: number; mrr: number }> = {};
        for (const course of COURSES) {
          const subset = cases.filter((item) => item.course === course);
          let recallSum = 0;
          let rrSum = 0;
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
            rrSum += ranks.length > 0 ? 1 / Math.min(...ranks) : 0;
          }
          scores[course] = { recall: recallSum / subset.length, mrr: rrSum / subset.length };
        }

        rows.push({
          vector,
          keyword,
          browserRecall: scores.browser.recall,
          browserMrr: scores.browser.mrr,
          concurrencyRecall: scores.concurrency.recall,
          concurrencyMrr: scores.concurrency.mrr,
          averageRecall: (scores.browser.recall + scores.concurrency.recall) / 2,
        });
        console.log(
          `v=${vector.toFixed(1)} k=${keyword.toFixed(1)}  ` +
            `browser ${scores.browser.recall.toFixed(3)}/${scores.browser.mrr.toFixed(3)}  ` +
            `concurrency ${scores.concurrency.recall.toFixed(3)}/${scores.concurrency.mrr.toFixed(3)}`,
        );
      }
    } finally {
      await store.setting.update({ where: { key: SETTING_KEY }, data: { value: originalValue } });
    }

    console.log('\n=== 按平均 recall@5 排序 ===');
    console.log('vector/keyword | browser R/M | concurrency R/M | avgRecall');
    for (const row of [...rows].sort((left, right) => right.averageRecall - left.averageRecall)) {
      console.log(
        `  ${row.vector.toFixed(1)} / ${row.keyword.toFixed(1)}   | ` +
          `${row.browserRecall.toFixed(3)} / ${row.browserMrr.toFixed(3)} | ` +
          `${row.concurrencyRecall.toFixed(3)} / ${row.concurrencyMrr.toFixed(3)} | ` +
          `${row.averageRecall.toFixed(4)}`,
      );
    }
  } finally {
    await store.$disconnect();
  }
}

void main();
