/**
 * 验证 excludeArticleId：排除某篇文章后，结果里不得出现该文章的块。
 * 对照组：不排除时，该 query 应当能命中本文（否则测试无意义）。
 * 用法：pnpm exec tsx eval/rag/check-exclude.ts
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { retrieveChunks } from '@/agent/rag/retrieval/retrieveChunks';

const LIMIT = 5;
const CONTROL_SAMPLE = 20;

interface EvalCase {
  course: string;
  query: string;
  articleSlug: string;
  heading: string;
}

async function main(): Promise<void> {
  const store = new PrismaClient({
    datasourceUrl: `file:${join(process.cwd(), 'eval/rag/eval.db')}`,
  });

  try {
    const articles = await store.article.findMany({ select: { id: true, slug: true } });
    const idBySlug = new Map(articles.map((article) => [article.slug, article.id]));

    const cases: EvalCase[] = [];
    for (const course of ['browser', 'concurrency']) {
      const text = readFileSync(join(process.cwd(), 'eval/rag/cases', `${course}-keywords.jsonl`), 'utf8');
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '' || trimmed.startsWith('//')) continue;
        cases.push(JSON.parse(trimmed) as EvalCase);
      }
    }

    console.log(`检查 ${cases.length} 条用例\n`);

    let leaks = 0;
    for (const item of cases) {
      const articleId = idBySlug.get(item.articleSlug);
      if (articleId === undefined) throw new Error(`找不到 slug ${item.articleSlug}`);

      const result = await retrieveChunks(
        { query: item.query, limit: LIMIT, excludeArticleId: articleId },
        { store },
        { includeHits: true },
      );
      const leakedHits = (result.hits ?? []).filter((hit) => hit.chunk.articleId === articleId);
      if (leakedHits.length > 0) {
        leaks += 1;
        console.log(`  [泄漏] ${item.query} → ${leakedHits.length} 条来自 ${item.articleSlug}`);
      }
    }
    console.log(`排除后泄漏：${leaks} 条\n`);

    let selfFound = 0;
    for (const item of cases.slice(0, CONTROL_SAMPLE)) {
      const articleId = idBySlug.get(item.articleSlug);
      if (articleId === undefined) throw new Error(`找不到 slug ${item.articleSlug}`);

      const result = await retrieveChunks(
        { query: item.query, limit: LIMIT, excludeArticleId: null },
        { store },
        { includeHits: true },
      );
      const selfHits = (result.hits ?? []).filter((hit) => hit.chunk.articleId === articleId);
      if (selfHits.length > 0) selfFound += 1;
    }
    console.log(`对照组（不排除，抽样 ${CONTROL_SAMPLE} 条）：命中本文 ${selfFound} 条`);

    const passed = leaks === 0 && selfFound > 0;
    console.log(`\n${passed ? '✅ 通过' : '❌ 失败'}`);
    if (!passed) process.exitCode = 1;
  } finally {
    await store.$disconnect();
  }
}

void main();
