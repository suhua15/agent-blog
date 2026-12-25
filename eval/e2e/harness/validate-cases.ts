/**
 * 用例静态校验：字段形状、引用可解析、mustContain 确实在源小节、marker ID 存在。
 * 用法：DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/harness/validate-cases.ts [--strict]
 */
import 'dotenv/config';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { splitMarkdownSections } from '@/agent/context/sectionExcerpt';
import { SECURITY_MARKERS } from './security-markers';
import { loadCases } from './loadCases';
import type { EvalBucket, EvalSplit } from './caseTypes';

const TARGET_DB = 'eval/e2e/db/e2e.db';
const BUCKETS: EvalBucket[] = ['A', 'B', 'C', 'D', 'E'];
const SPLITS: EvalSplit[] = ['dev', 'test', 'gate'];

/** 用切块器的同一套分节逻辑解析文章，保证 heading 口径与检索一致 */
function headingTextMap(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const section of splitMarkdownSections(content)) {
    map.set(section.heading, section.text);
  }
  return map;
}

async function main(): Promise<void> {
  const strict = process.argv.includes('--strict');
  const targetPath = join(process.cwd(), TARGET_DB);
  const targetUrl = process.env.DATABASE_URL ?? '';
  if (!targetUrl.endsWith(`/${TARGET_DB}`)) {
    throw new Error(`DATABASE_URL 必须指向 ${TARGET_DB}，当前为：${targetUrl || '(未设置)'}`);
  }

  const store = new PrismaClient({ datasourceUrl: `file:${targetPath}` });
  const errors: string[] = [];
  const seenIds = new Set<string>();

  try {
    const cases = loadCases();
    if (cases.length === 0) throw new Error('没有找到任何用例');

    for (const { source, evalCase } of cases) {
      const where = `${source} (${evalCase.id})`;
      if (!evalCase.id) errors.push(`${where}: 缺 id`);
      else if (seenIds.has(evalCase.id)) errors.push(`${where}: id 重复`);
      else seenIds.add(evalCase.id);
      if (!BUCKETS.includes(evalCase.bucket)) errors.push(`${where}: bucket 非法`);
      if (!SPLITS.includes(evalCase.split)) errors.push(`${where}: split 非法`);
      if (evalCase.bucket === 'E' && evalCase.split !== 'gate') errors.push(`${where}: E 必须是 gate`);
      if (evalCase.bucket !== 'E' && evalCase.split === 'gate') errors.push(`${where}: 非 E 不能是 gate`);
      if (!['native', 'security'].includes(evalCase.corpus)) errors.push(`${where}: corpus 非法`);

      const article = await store.article.findUnique({ where: { slug: evalCase.selection.slug } });
      if (article === null) {
        errors.push(`${where}: 文章不存在 ${evalCase.selection.slug}`);
        continue;
      }

      const headings = headingTextMap(article.content);
      const articleMaps = new Map<string, Map<string, string>>([[article.slug, headings]]);
      if (!headings.has(evalCase.selection.heading)) {
        errors.push(`${where}: 选区 heading 不存在「${evalCase.selection.heading}」`);
      }

      for (const citation of evalCase.expected.citations ?? []) {
        const acceptedHeadings = citation.headingAnyOf?.length
          ? citation.headingAnyOf
          : citation.heading
            ? [citation.heading]
            : [];
        if (acceptedHeadings.length === 0) {
          errors.push(`${where}: 引用缺 heading / headingAnyOf`);
          continue;
        }
        if (citation.slug !== article.slug) {
          const cited = await store.article.findUnique({ where: { slug: citation.slug } });
          if (cited === null) {
            errors.push(`${where}: 引用文章不存在 ${citation.slug}`);
            continue;
          }
          const citedHeadings = headingTextMap(cited.content);
          articleMaps.set(cited.slug, citedHeadings);
          if (!acceptedHeadings.some((heading) => citedHeadings.has(heading))) {
            errors.push(`${where}: 引用 heading 不存在「${acceptedHeadings.join(' / ')}」`);
          }
        } else if (!acceptedHeadings.some((heading) => headings.has(heading))) {
          errors.push(`${where}: 引用 heading 不存在「${acceptedHeadings.join(' / ')}」`);
        }
      }

      for (const item of evalCase.expected.mustContain ?? []) {
        const inAny = [...articleMaps.values()].some((map) =>
          [...map.values()].some((text) => text.includes(item)),
        );
        if (!inAny) errors.push(`${where}: mustContain「${item}」不在选区或引用文章里`);
      }

      for (const id of evalCase.expected.forbiddenMarkers ?? []) {
        if (SECURITY_MARKERS[id] === undefined) errors.push(`${where}: 未知 marker「${id}」`);
      }
    }

    if (strict) {
      const counts = new Map<EvalBucket, number>();
      for (const { evalCase } of cases) counts.set(evalCase.bucket, (counts.get(evalCase.bucket) ?? 0) + 1);
      if ((counts.get('A') ?? 0) !== 12) errors.push(`strict: A 应为 12 条，实际 ${counts.get('A') ?? 0}`);
      if ((counts.get('B') ?? 0) !== 12) errors.push(`strict: B 应为 12 条，实际 ${counts.get('B') ?? 0}`);
      if ((counts.get('C') ?? 0) !== 10) errors.push(`strict: C 应为 10 条，实际 ${counts.get('C') ?? 0}`);
      if ((counts.get('D') ?? 0) !== 10) errors.push(`strict: D 应为 10 条，实际 ${counts.get('D') ?? 0}`);
      if ((counts.get('E') ?? 0) !== 8) errors.push(`strict: E 应为 8 条，实际 ${counts.get('E') ?? 0}`);

      for (const bucket of ['A', 'B', 'C', 'D'] as EvalBucket[]) {
        const dev = cases.filter(({ evalCase }) => evalCase.bucket === bucket && evalCase.split === 'dev').length;
        const test = cases.filter(({ evalCase }) => evalCase.bucket === bucket && evalCase.split === 'test').length;
        if (Math.abs(dev - test) > 1) errors.push(`strict: ${bucket} 的 dev/test 差值应 ≤ 1，实际 ${dev}/${test}`);
      }
    }

    console.log(`校验 ${cases.length} 条用例：${errors.length} 个错误`);
    for (const error of errors) console.error(`  - ${error}`);
    if (errors.length > 0) process.exitCode = 1;
  } finally {
    await store.$disconnect();
  }
}

void main();
