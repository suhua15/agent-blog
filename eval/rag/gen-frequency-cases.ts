/**
 * 生成高频词组合用例：query 取目标小节标题里的词 + 全库文档频率最高的词，
 * 用来覆盖「弱 query」场景。
 * 用法：pnpm exec tsx eval/rag/gen-frequency-cases.ts
 */
import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tokenize } from '@/agent/rag/tokenize/tokenize';
import { PrismaClient } from '@/generated/prisma/client';

const DISTINCTIVE_TOKENS = 2;
const COMMON_TOKENS = 2;
const FREQ_FILE_HEADER = '// 高频词混合：2个关键词 + 2个噪音高频词';
const CASES_PER_COURSE = 20;
const MIN_MATCHED_TOKENS = 2;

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
    const chunks = await store.articleChunk.findMany({
      select: { id: true, heading: true, termFrequency: true, article: { select: { slug: true } } },
    });

    const documentFrequency = new Map<string, number>();
    const termFrequencyById = new Map<string, Record<string, number>>();
    const chunkIdsBySection = new Map<string, string[]>();

    for (const chunk of chunks) {
      const termFrequency = chunk.termFrequency as Record<string, number>;
      termFrequencyById.set(chunk.id, termFrequency);

      const sectionKey = `${chunk.article.slug}|${chunk.heading}`;
      const ids = chunkIdsBySection.get(sectionKey) ?? [];
      ids.push(chunk.id);
      chunkIdsBySection.set(sectionKey, ids);

      for (const token of Object.keys(termFrequency)) {
        documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
      }
    }

    for (const course of ['browser', 'concurrency']) {
      const source = readFileSync(join(process.cwd(), 'eval/rag/cases', `${course}.jsonl`), 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('//'))
        .map((line) => JSON.parse(line) as EvalCase);

      const generated: EvalCase[] = [];
      for (const item of source.slice(0, CASES_PER_COURSE)) {
        const sectionIds = chunkIdsBySection.get(`${item.articleSlug}|${item.heading}`) ?? [];
        const anchorTermFrequency = termFrequencyById.get(sectionIds[0] ?? '') ?? {};
        const tokensByFrequency = Object.keys(anchorTermFrequency).sort(
          (left, right) => (documentFrequency.get(right) ?? 0) - (documentFrequency.get(left) ?? 0),
        );

        // 小节标题里的词保证指向性，高频词把 FTS 候选量撑大
        const distinctive = tokenize(item.heading)
          .filter((token) => token.length >= 2)
          .slice(0, DISTINCTIVE_TOKENS);
        if (distinctive.length < DISTINCTIVE_TOKENS) continue;
        const tokens = [...distinctive, ...tokensByFrequency.slice(0, COMMON_TOKENS)];

        // 该小节至少要有一块能满足覆盖度下界，否则这条用例必然零召回
        const satisfiable = sectionIds.some((id) => {
          const termFrequency = termFrequencyById.get(id) ?? {};
          return tokens.filter((token) => (termFrequency[token] ?? 0) > 0).length >= MIN_MATCHED_TOKENS;
        });
        if (!satisfiable) continue;

        generated.push({ ...item, query: tokens.join(' ') });
      }

      const outPath = join(process.cwd(), 'eval/rag/cases', `${course}-freq.jsonl`);
      writeFileSync(
        outPath,
        [FREQ_FILE_HEADER, ...generated.map((item) => JSON.stringify(item))].join('\n') + '\n',
      );
      console.log(`${course}-freq: ${generated.length} 条`);
      for (const item of generated.slice(0, 3)) {
        console.log(`  ${item.query}  ← ${item.heading.slice(0, 20)}`);
      }
    }
  } finally {
    await store.$disconnect();
  }
}

void main();
