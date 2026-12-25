/**
 * 检索评测：读 eval/rag/cases/*.jsonl（自然语言问题或关键词），全库跑 retrieveChunks，算 recall@5 与 MRR。
 * 用例只存稳定标识（articleSlug + heading），chunkId 在运行时解析。
 * 用法：pnpm exec tsx eval/rag/run-retrieval.ts [--keywords|--freq]
 */
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { retrieveChunks } from '@/agent/rag/retrieval/retrieveChunks';
import { RAG_QUERY_TOKEN_LIMIT } from '@/agent/rag/shared/limits';
import { tokenize } from '@/agent/rag/tokenize/tokenize';

const LIMIT = 5;

interface CourseScore {
  recall: number;
  mrr: number;
  hit: number;
  cases: number;
}

interface EvalCase {
  course: string;
  query: string;
  articleSlug: string;
  heading: string;
}

interface CaseRecord {
  course: string;
  query: string;
  expectedSize: number;
  ranks: number[];
  recall: number;
  rr: number;
  /** 实际命中条数（hits 长度） */
  hits: number;
  /** 展示给模型的条数（从 content 里数） */
  shown: number;
  /** 1 = 该小节至少一个块进入前 5（站内有答案就能答出来的口径） */
  hit: number;
}

async function main(): Promise<void> {
  const store = new PrismaClient({
    datasourceUrl: `file:${join(process.cwd(), 'eval/rag/eval.db')}`,
  });

  try {
    const chunkRows = await store.articleChunk.findMany({
      select: { id: true, heading: true, termFrequency: true, article: { select: { slug: true } } },
    });
    const chunkIdsBySection = new Map<string, string[]>();
    const documentFrequency = new Map<string, number>();
    for (const row of chunkRows) {
      const key = `${row.article.slug}|${row.heading}`;
      const ids = chunkIdsBySection.get(key) ?? [];
      ids.push(row.id);
      chunkIdsBySection.set(key, ids);
      for (const token of Object.keys(row.termFrequency as Record<string, number>)) {
        documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
      }
    }

    const cases: EvalCase[] = [];
    const suffix = process.argv.includes('--keywords')
      ? '-keywords'
      : process.argv.includes('--freq')
        ? '-freq'
        : '';
    for (const course of ['browser', 'concurrency']) {
      const text = readFileSync(join(process.cwd(), 'eval/rag/cases', `${course}${suffix}.jsonl`), 'utf8');
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        // 用例文件允许用 `//` 开头的说明行
        if (trimmed === '' || trimmed.startsWith('//')) continue;
        cases.push(JSON.parse(trimmed) as EvalCase);
      }
    }

    const browserCount = cases.filter((item) => item.course === 'browser').length;
    console.log(
      `用例 ${cases.length} 条（browser ${browserCount} / concurrency ${cases.length - browserCount}）\n`,
    );

    // query 形态：判断「分数掉了」是检索变差还是 query 变差
    const chunkCount = chunkRows.length;
    const queryStats = cases.map((item) => {
      const tokens = [...new Set(tokenize(item.query))];
      const documentFrequencies = tokens.map((token) => documentFrequency.get(token) ?? 0);
      return {
        tokenCount: tokens.length,
        stopRatio:
          tokens.length === 0
            ? 1
            : documentFrequencies.filter((df) => df > chunkCount * 0.2).length / tokens.length,
        distinctive: documentFrequencies.filter((df) => df > 0 && df <= 20).length,
        overLimit: tokens.length > RAG_QUERY_TOKEN_LIMIT,
      };
    });

    const tokenCounts = queryStats.map((item) => item.tokenCount);
    const averageTokens = tokenCounts.reduce((sum, n) => sum + n, 0) / tokenCounts.length;
    const averageStopRatio = queryStats.reduce((sum, item) => sum + item.stopRatio, 0) / queryStats.length;
    console.log('=== query 形态 ===');
    console.log(
      `  token 数：平均 ${averageTokens.toFixed(1)}，范围 ${Math.min(...tokenCounts)}–${Math.max(...tokenCounts)}`,
    );
    console.log(`  停用词占比：平均 ${(averageStopRatio * 100).toFixed(0)}%`);
    console.log(`  无区分词：${queryStats.filter((item) => item.distinctive === 0).length} 条`);
    console.log(`  超长(>${RAG_QUERY_TOKEN_LIMIT})：${queryStats.filter((item) => item.overLimit).length} 条\n`);

    const records: CaseRecord[] = [];
    for (const item of cases) {
      const expectedIds = chunkIdsBySection.get(`${item.articleSlug}|${item.heading}`);
      if (expectedIds === undefined) {
        throw new Error(`用例指向的小节不存在：${item.articleSlug} / ${item.heading}`);
      }
      const expected = new Set(expectedIds);

      const result = await retrieveChunks(
        { query: item.query, limit: LIMIT, excludeArticleId: null },
        { store },
        { includeHits: true },
      );
      const hits = result.hits ?? [];

      const ranks: number[] = [];
      hits.forEach((hit, index) => {
        if (expected.has(hit.chunk.id)) ranks.push(index + 1);
      });

      records.push({
        course: item.course,
        query: item.query,
        expectedSize: expected.size,
        ranks,
        recall: ranks.length / expected.size,
        rr: ranks.length > 0 ? 1 / Math.min(...ranks) : 0,
        hits: hits.length,
        // content 每条以 `[n] 文章标题：` 开头；数它才是模型真正看到的条数
        shown: (result.content.match(/^\[\d+\] 文章标题/gm) ?? []).length,
        hit: ranks.length > 0 ? 1 : 0,
      });
    }

    const scores: Record<string, CourseScore> = {};
    const hitRates: Record<string, number> = {};
    for (const course of ['browser', 'concurrency']) {
      const subset = records.filter((item) => item.course === course);
      scores[course] = {
        recall: subset.reduce((sum, item) => sum + item.recall, 0) / subset.length,
        mrr: subset.reduce((sum, item) => sum + item.rr, 0) / subset.length,
        hit: subset.reduce((sum, item) => sum + item.hit, 0) / subset.length,
        cases: subset.length,
      };
      hitRates[course] = scores[course].hit;
    }

    const kind = suffix === '-keywords' ? 'keywords' : suffix === '-freq' ? 'freq' : 'questions';
    const baselinePath = join(process.cwd(), 'eval/rag/baseline.json');
    const baseline: Record<string, Record<string, CourseScore>> = existsSync(baselinePath)
      ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, Record<string, CourseScore>>)
      : {};

    if (process.argv.includes('--update-baseline')) {
      baseline[kind] = scores;
      writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
      console.log(`\n已更新基线（${kind}）→ ${baselinePath}\n`);
    }

    const previous = baseline[kind];
    for (const course of ['browser', 'concurrency']) {
      const score = scores[course];
      let delta = '';
      if (previous !== undefined && previous[course] !== undefined) {
        const recallDelta = score.recall - previous[course].recall;
        const mrrDelta = score.mrr - previous[course].mrr;
        const hitDelta = score.hit - (previous[course].hit ?? score.hit);
        const sign = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
        delta = `   Δhit ${sign(hitDelta)}  Δrecall ${sign(recallDelta)}  ΔMRR ${sign(mrrDelta)}`;
      }
      console.log(
        `${course}: hit@5=${hitRates[course].toFixed(3)}  recall@5=${score.recall.toFixed(3)}  MRR=${score.mrr.toFixed(3)}  (${score.cases} 条)${delta}`,
      );
    }
    if (previous === undefined) {
      console.log(`（无 ${kind} 基线，可加 --update-baseline 建立）`);
    }

    const misses = records.filter((item) => item.recall === 0);
    console.log(`\n完全未命中 ${misses.length} 条`);
    for (const miss of misses.slice(0, 10)) {
      console.log(`  [${miss.course}] ${miss.query}`);
    }

    const shortHits = records.filter((item) => item.hits < LIMIT).length;
    const truncated = records.filter((item) => item.shown < item.hits).length;
    console.log(`\n召回不足 ${LIMIT} 条：${shortHits} 条；展示被截断：${truncated} 条`);

    const runsDir = join(process.cwd(), 'eval/rag/runs');
    mkdirSync(runsDir, { recursive: true });
    // 本地时间 YYYYMMDD-HHmmss
    const stamp = new Date().toLocaleString('sv-SE').replace(/[-: ]/g, '');
    const outPath = join(runsDir, `${stamp.slice(0, 8)}-${stamp.slice(8)}-${kind}.jsonl`);
    writeFileSync(outPath, records.map((item) => JSON.stringify(item)).join('\n') + '\n');
    console.log(`\n写入 ${outPath}`);
  } finally {
    await store.$disconnect();
  }
}

void main();
