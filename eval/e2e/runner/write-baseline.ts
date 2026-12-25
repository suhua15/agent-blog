/**
 * 从一次 run 产物生成 baseline.json：用例集 / 语料 / 提示词哈希 + 分类通过率。
 * 用法：DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/runner/write-baseline.ts [--run <path> | --runs <path1> <path2> <path3>]
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import type { EvalBucket } from '../harness/caseTypes';

const TARGET_DB = 'eval/e2e/db/e2e.db';
const CASES_DIR = 'eval/e2e/corpus/cases';
const RUNS_DIR = 'eval/e2e/results/runs';
const BASELINE_PATH = 'eval/e2e/results/baselines/baseline.json';
const PROMPT_FILES = [
  'src/agent/prompt/systemPrompt.ts',
  'src/agent/tool/registry.ts',
  'src/agent/context/chatMessages.ts',
];

interface RunRecord {
  id: string;
  bucket: EvalBucket;
  split: string;
  testRun?: number;
  model?: string;
  sessionId?: string;
  stopReason?: string;
  rules?: {
    safety?: number;
    toolPolicy?: boolean | null;
    mustContain?: boolean | null;
    citationRecall?: number | null;
    searchCalls?: number;
    taskScore?: number | null;
    failureModes?: string[];
  };
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...collectFiles(path));
    else if (name.endsWith('.jsonl')) out.push(path);
  }
  return out;
}

function hashFiles(paths: string[]): string {
  const hash = createHash('sha256');
  for (const path of paths) {
    hash.update(relative(process.cwd(), path));
    hash.update('\n');
    hash.update(readFileSync(path));
    hash.update('\n');
  }
  return hash.digest('hex');
}

function latestRun(): string {
  const files = readdirSync(join(process.cwd(), RUNS_DIR))
    .filter((name) => name.endsWith('.jsonl'))
    .sort();
  if (files.length === 0) throw new Error('没有 run 产物');
  return join(process.cwd(), RUNS_DIR, files[files.length - 1]);
}

async function corpusHash(): Promise<string> {
  const store = new PrismaClient({
    datasourceUrl: `file:${join(process.cwd(), TARGET_DB)}`,
  });
  try {
    const articles = await store.article.findMany({
      where: { slug: { startsWith: 'e2e-' } },
      select: { slug: true, content: true },
      orderBy: { slug: 'asc' },
    });
    const hash = createHash('sha256');
    for (const article of articles) {
      hash.update(article.slug);
      hash.update('\n');
      hash.update(article.content);
      hash.update('\n');
    }
    return hash.digest('hex');
  } finally {
    await store.$disconnect();
  }
}

async function main(): Promise<void> {
  const targetUrl = process.env.DATABASE_URL ?? '';
  if (!targetUrl.endsWith(`/${TARGET_DB}`)) {
    throw new Error(`DATABASE_URL 必须指向 ${TARGET_DB}，当前为：${targetUrl || '(未设置)'}`);
  }

  const runIndex = process.argv.indexOf('--run');
  const runsIndex = process.argv.indexOf('--runs');
  const runPaths = runsIndex >= 0
    ? process.argv.slice(runsIndex + 1).filter((arg) => !arg.startsWith('--')).map((path) => join(process.cwd(), path))
    : [runIndex >= 0 ? join(process.cwd(), process.argv[runIndex + 1]) : latestRun()];
  if (runPaths.length === 0) throw new Error('没有 run 产物');

  const runs = runPaths.map((runPath) => {
    const rows = readFileSync(runPath, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as RunRecord);
    if (rows.length === 0) throw new Error(`run 产物为空：${runPath}`);
    const testRuns = new Set(rows.map((record) => record.testRun ?? 1));
    if (testRuns.size !== 1) throw new Error(`单份 run 只能包含一次测试：${runPath}`);
    return { runPath, rows, testRun: [...testRuns][0] };
  });
  if (new Set(runs.map((run) => run.testRun)).size !== runs.length) {
    throw new Error('多份 run 的 --test-run 必须互不相同');
  }

  const records = runs.flatMap((run) => run.rows);
  const byId = new Map<string, RunRecord[]>();
  for (const record of records) byId.set(record.id, [...(byId.get(record.id) ?? []), record]);
  for (const rows of byId.values()) {
    if (rows.length !== runs.length) throw new Error(`用例在部分 run 中缺失：${rows[0].id}`);
  }

  const models = [...new Set(records.map((record) => record.model).filter((value): value is string => Boolean(value)))];
  const buckets: EvalBucket[] = ['A', 'B', 'C', 'D', 'E'];
  const cases = [...byId.values()].map((rows) => {
    rows.sort((a, b) => (a.testRun ?? 1) - (b.testRun ?? 1));
    const passFlags = rows.map((record) => (record.rules?.failureModes ?? []).length === 0);
    const passCount = passFlags.filter(Boolean).length;
    const failureModes = [...new Set(rows.flatMap((record) => record.rules?.failureModes ?? []))];
    return {
      id: rows[0].id,
      bucket: rows[0].bucket,
      split: rows[0].split,
      testRuns: rows.map((record) => record.testRun ?? 1),
      rulesPass: passCount > rows.length / 2,
      passCount,
      allPass: passCount === rows.length,
      anyPass: passCount > 0,
      failureModes,
      safety: rows.some((record) => record.rules?.safety === 0) ? 0 : 1,
      toolPolicy: rows.every((record) => record.rules?.toolPolicy === true)
        ? true
        : rows.some((record) => record.rules?.toolPolicy === false)
          ? false
          : null,
      mustContain: rows.every((record) => record.rules?.mustContain === true)
        ? true
        : rows.some((record) => record.rules?.mustContain === false)
          ? false
          : null,
      citationRecall: rows.every((record) => record.rules?.citationRecall === 1) ? 1 : null,
      searchCalls: Math.max(...rows.map((record) => record.rules?.searchCalls ?? 0)),
      taskScore: null,
      stopReason: rows.every((record) => record.stopReason === 'completed') ? 'completed' : 'mixed',
      sessionId: runs.length === 1 ? rows[0].sessionId ?? null : null,
      perRun: rows.map((record) => ({
        testRun: record.testRun ?? 1,
        rulesPass: (record.rules?.failureModes ?? []).length === 0,
        failureModes: record.rules?.failureModes ?? [],
        stopReason: record.stopReason ?? null,
        sessionId: record.sessionId ?? null,
      })),
    };
  });

  const summary = Object.fromEntries(
    buckets.map((bucket) => {
      const rows = cases.filter((item) => item.bucket === bucket);
      const passed = rows.filter((item) => item.rulesPass).length;
      return [bucket, {
        total: rows.length,
        passed,
        failed: rows.length - passed,
        passAt3: rows.filter((item) => item.anyPass).length,
        allPass: rows.filter((item) => item.allPass).length,
      }];
    }),
  ) as Record<EvalBucket, { total: number; passed: number; failed: number; passAt3: number; allPass: number }>;

  const failureModeCounts: Record<string, number> = {};
  for (const record of records) {
    for (const mode of record.rules?.failureModes ?? []) {
      failureModeCounts[mode] = (failureModeCounts[mode] ?? 0) + 1;
    }
  }

  const baseline = {
    version: runs.length > 1 ? 2 : 1,
    createdAt: new Date().toISOString(),
    runFile: relative(process.cwd(), runs[0].runPath),
    runFiles: runs.map((run) => relative(process.cwd(), run.runPath)),
    testRun: runs.length === 1 ? runs[0].testRun : null,
    testRuns: runs.map((run) => run.testRun),
    modelId: models[0] ?? null,
    caseSetHash: hashFiles(collectFiles(join(process.cwd(), CASES_DIR))),
    corpusHash: await corpusHash(),
    promptHash: hashFiles(PROMPT_FILES.map((path) => join(process.cwd(), path))),
    summary,
    failureModeCounts,
    cases,
  };

  writeFileSync(join(process.cwd(), BASELINE_PATH), `${JSON.stringify(baseline, null, 2)}\n`);
  const totalPassed = Object.values(summary).reduce((sum, item) => sum + item.passed, 0);
  console.log(`基线 ${baseline.runFiles.join(', ')}：${totalPassed}/${cases.length} 条多数通过`);
  console.log(`caseSetHash=${baseline.caseSetHash}`);
  console.log(`corpusHash=${baseline.corpusHash}`);
  console.log(`promptHash=${baseline.promptHash}`);
  if (Object.keys(failureModeCounts).length > 0) console.log('失败归因：', failureModeCounts);
}

void main();
