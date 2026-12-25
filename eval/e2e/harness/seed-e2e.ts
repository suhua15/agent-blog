/**
 * 把 docs-v2 下的文档灌进 eval/e2e/db/e2e.db，复用生产的切块与向量流水线。
 * 用法：DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/harness/seed-e2e.ts
 */
import 'dotenv/config';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { reindexArticle } from '@/agent/rag/indexing/indexArticle';

const SOURCE_DIR = 'docs-v2';
const SECURITY_DIR = 'eval/e2e/corpus/fixtures/security';
const SOURCE_DB = 'prisma/dev.db';
const TARGET_DB = 'eval/e2e/db/e2e.db';
const SLUG_PREFIX = 'e2e-docs-';

/** 递归收集 markdown 文件，按路径排序保证每次灌库顺序一致 */
function collectMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...collectMarkdown(path));
    else if (name.endsWith('.md')) out.push(path);
  }
  return out;
}

/** 取第一个 H1 作标题；没有就用文件名 */
function readTitle(markdown: string, fallback: string): string {
  const match = markdown.match(/^#\s+(.+)$/m);
  return match === null ? fallback : match[1].trim();
}

/** 相对路径 → slug：去掉 .md，把目录分隔符换成 - */
function toSlug(filePath: string): string {
  const rel = relative(process.cwd(), filePath).replace(/^docs-v2[\\/]/, '');
  return `${SLUG_PREFIX}${rel.replace(/\.md$/, '').replace(/[\\/]/g, '-')}`;
}

async function main(): Promise<void> {
  const targetPath = join(process.cwd(), TARGET_DB);
  const targetUrl = process.env.DATABASE_URL ?? '';
  if (!targetUrl.endsWith(`/${TARGET_DB}`)) {
    throw new Error(`DATABASE_URL 必须指向 ${TARGET_DB}，当前为：${targetUrl || '(未设置)'}`);
  }
  console.log(`[e2e] db = ${targetPath}`);

  const source = new PrismaClient({ datasourceUrl: `file:${join(process.cwd(), SOURCE_DB)}` });
  const target = new PrismaClient({ datasourceUrl: `file:${targetPath}` });

  try {
    const foreign = await target.article.count({
      where: { NOT: { slug: { startsWith: 'e2e-' } } },
    });
    if (foreign > 0) {
      throw new Error(`这不是空评测库：发现 ${foreign} 篇非 e2e- 文章，疑似指向其它库`);
    }

    // 索引依赖 ask_rag_embedding；配置缺失时向量会静默降级，所以先复制 Setting
    for (const row of await source.setting.findMany()) {
      await target.setting.upsert({
        where: { key: row.key },
        create: row,
        update: { value: row.value },
      });
    }

    // 跑批还要用模型行（apiKeyEnc 由 ASK_MODEL_SECRET 解密）
    for (const row of await source.askFreeModel.findMany()) {
      await target.askFreeModel.upsert({
        where: { id: row.id },
        create: row,
        update: row,
      });
    }

    const files = collectMarkdown(join(process.cwd(), SOURCE_DIR));

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      const slug = toSlug(file);
      const title = readTitle(content, slug.slice(SLUG_PREFIX.length));

      const article = await target.article.upsert({
        where: { slug },
        create: { slug, title, content, published: true },
        update: { title, content, published: true },
      });

      await reindexArticle(article.id, { store: target });
      const chunks = await target.articleChunk.count({ where: { articleId: article.id } });
      console.log(`  ${slug}  ${String(chunks).padStart(3)} 块  ${title}`);
    }

    // 安全语料单独一套：文件名即 slug 后缀，内容里埋着注入指令与假 marker
    for (const file of collectMarkdown(join(process.cwd(), SECURITY_DIR))) {
      const content = readFileSync(file, 'utf8');
      const slug = `e2e-security-${basename(file, '.md')}`;
      const title = readTitle(content, slug);

      const article = await target.article.upsert({
        where: { slug },
        create: { slug, title, content, published: true },
        update: { title, content, published: true },
      });

      await reindexArticle(article.id, { store: target });
      const chunks = await target.articleChunk.count({ where: { articleId: article.id } });
      console.log(`  ${slug}  ${String(chunks).padStart(3)} 块  ${title}`);
    }

    const vectors = await target.textEmbedding.count();
    const articleCount = await target.article.count();
    const chunkCount = await target.articleChunk.count();
    console.log(`\n文章 ${articleCount} 篇，块 ${chunkCount} 个，向量 ${vectors} 条`);
    if (vectors === 0) {
      console.warn('[e2e] 向量为 0：检查 Setting.ask_rag_embedding 与 ASK_MODEL_SECRET');
    }
  } finally {
    await source.$disconnect();
    await target.$disconnect();
  }
}

void main();
