/**
 * 切块探针：不碰数据库、不调 embedding，只看 buildChunks 在真实语料上的产物。
 * 用法：pnpm exec tsx eval/rag/probe-chunks.ts
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildChunks } from '@/agent/rag/chunking/chunkSection';

const COMMENT_START = /<div><strong>精选留言（\d+）<\/strong><\/div>/;

/** 截掉文末「精选留言」块 */
function stripComments(markdown: string): string {
  const index = markdown.search(COMMENT_START);
  return index === -1 ? markdown : markdown.slice(0, index).trimEnd();
}

const SAMPLE_PER_COURSE = 3;
const statsOnly = process.argv.includes('--stats');

for (const course of ['browser', 'concurrency']) {
  const base = join(process.cwd(), 'eval/rag/corpus', course);
  const files = readdirSync(base).filter((name) => name.endsWith('.md'));

  if (statsOnly) {
    const all: number[] = [];
    let rawChars = 0;
    const perFile: Array<{ title: string; count: number }> = [];

    for (const file of files) {
      const raw = readFileSync(join(base, file), 'utf8');
      const body = stripComments(raw);
      rawChars += body.length;
      const chunks = buildChunks(file.replace(/\.md$/, ''), body);
      all.push(...chunks.map((chunk) => chunk.text.length));
      perFile.push({ title: file.replace(/\.md$/, ''), count: chunks.length });
    }

    all.sort((a, b) => a - b);
    const tiny = all.filter((n) => n < 200).length;
    const normal = all.filter((n) => n >= 200 && n <= 1200).length;
    const large = all.filter((n) => n > 1200).length;

    console.log(`\n══════ ${course} ══════`);
    console.log(`篇数 ${files.length}，正文字符 ${rawChars}，块数 ${all.length}`);
    console.log(`块长  min ${all[0]} / p50 ${all[Math.floor(all.length / 2)]} / max ${all[all.length - 1]}`);
    console.log(`分布  <200: ${tiny}   200–1200: ${normal}   >1200: ${large}`);
    console.log(`每篇块数 ${perFile.map((f) => f.count).join(', ')}`);
    continue;
  }

  console.log(`\n══════ ${course} ══════`);
  for (const file of files.slice(0, SAMPLE_PER_COURSE)) {
    const raw = readFileSync(join(base, file), 'utf8');
    const title = file.replace(/\.md$/, '');
    const body = stripComments(raw);
    const chunks = buildChunks(title, body);
    const lengths = chunks.map((chunk) => chunk.text.length);
    const max = Math.max(...lengths);
    const min = Math.min(...lengths);
    const avg = Math.round(lengths.reduce((sum, n) => sum + n, 0) / lengths.length);

    console.log(`\n── ${title}`);
    console.log(
      `   原文 ${raw.length} 字 → 剥离评论 ${body.length} 字 → ${chunks.length} 块（min ${min} / avg ${avg} / max ${max}）`,
    );

    for (const chunk of chunks.slice(0, 4)) {
      const preview = chunk.text.slice(0, 60).replace(/\s+/g, ' ');
      console.log(`   [${chunk.ordinal}] ${chunk.heading} :: ${preview}`);
    }
    if (chunks.length > 4) console.log(`   …共 ${chunks.length} 块`);
  }
}
