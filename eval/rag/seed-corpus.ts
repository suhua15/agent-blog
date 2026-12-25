/**
 * 把 eval/rag/corpus 下的课程 markdown 灌进 eval/rag/eval.db，复用生产索引流水线。
 * 用法：pnpm exec tsx eval/rag/seed-corpus.ts
 */
import 'dotenv/config';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { reindexArticle } from '@/agent/rag/indexing/indexArticle';

const COMMENT_START = /<div><strong>精选留言（\d+）<\/strong><\/div>/;

/** 截掉文末「精选留言」块 */
function stripComments(markdown: string): string {
  const index = markdown.search(COMMENT_START);
  return index === -1 ? markdown : markdown.slice(0, index).trimEnd();
}

async function main(): Promise<void> {
  const evalDbPath = join(process.cwd(), 'eval/rag/eval.db');
  console.log(`[eval] db = ${evalDbPath}`);

  const store = new PrismaClient({ datasourceUrl: `file:${evalDbPath}` });

  try {
    // 指错库的兜底：评测库里只允许 eval- 前缀的文章
    const foreign = await store.article.count({
      where: { NOT: { slug: { startsWith: 'eval-' } } },
    });
    if (foreign > 0) {
      throw new Error(`这不是空评测库：发现 ${foreign} 篇非 eval- 文章，疑似指向 dev.db`);
    }

    let grandTotal = 0;

    for (const course of ['browser', 'concurrency'] as const) {
      const base = join(process.cwd(), 'eval/rag/corpus', course);
      const files = readdirSync(base)
        .filter((name) => name.endsWith('.md'))
        .sort();
      let courseTotal = 0;

      for (const [index, file] of files.entries()) {
        const title = file.replace(/\.md$/, '');
        const slug = `eval-${course}-${String(index + 1).padStart(2, '0')}`;
        const content = stripComments(readFileSync(join(base, file), 'utf8'));

        // reindexArticle 只索引已发布文章；评测库与生产隔离，这里 published 只是放行开关
        const article = await store.article.upsert({
          where: { slug },
          create: { slug, title, content, published: true },
          update: { title, content, published: true },
        });

        await reindexArticle(article.id, { store });
        const chunks = await store.articleChunk.count({ where: { articleId: article.id } });
        courseTotal += chunks;

        console.log(`  ${slug}  ${String(chunks).padStart(3)} 块  ${title.slice(0, 32)}`);
      }

      console.log(`\n${course}: ${files.length} 篇，${courseTotal} 块\n`);
      grandTotal += courseTotal;
    }

    console.log(`合计 ${grandTotal} 块`);
  } finally {
    await store.$disconnect();
  }
}

void main();
