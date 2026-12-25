import type { Prisma } from '@/generated/prisma/client';
import type { RagStore } from '@/agent/rag/shared/store';
import { tokenize } from '@/agent/rag/tokenize/tokenize';

/** FTS5 配置进索引签名；改这里必须重建 */
export const RAG_FTS_SPEC = {
  table: 'chunk_fts',
  tokenizer: 'unicode61',
  removeDiacritics: 0,
  tokenchars: '',
  columns: ['tokens', 'chunkId', 'articleId'],
} as const;

// 创建一张虚拟表
const CREATE_FTS_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS "chunk_fts" USING fts5(
  "tokens",
  "chunkId" UNINDEXED,
  "articleId" UNINDEXED,
  tokenize = "unicode61 remove_diacritics 0"
)`;

// 创建触发器article_chunk_ad，当ArticleChunk表里有行被删除的时候触发
// 去 chunk_fts 里删掉对应 chunkId 的那条 FTS 行
const CREATE_DELETE_TRIGGER_SQL = `CREATE TRIGGER IF NOT EXISTS "article_chunk_ad"
AFTER DELETE ON "ArticleChunk"
BEGIN
  DELETE FROM "chunk_fts" WHERE "chunkId" = old."id";
END`;

// 只给排查用：把 FTS 行、文章标题和块顺序拼成可读视图
const CREATE_READABLE_VIEW_SQL = `CREATE VIEW IF NOT EXISTS "chunk_fts_readable" AS
SELECT
  fts.rowid,
  article.title AS "articleTitle",
  article.slug,
  chunk.ordinal,
  chunk.heading,
  fts."chunkId",
  fts."articleId",
  fts."tokens"
FROM "chunk_fts" AS fts
JOIN "Article" AS article ON article."id" = fts."articleId"
JOIN "ArticleChunk" AS chunk ON chunk."id" = fts."chunkId"`;

const ensurePromises = new WeakMap<RagStore, Promise<void>>();

/** 幂等建 FTS 表与删除触发器；同一 store 只执行一次 */
export function ensureRagFtsSchema(store: RagStore): Promise<void> {
  const existing = ensurePromises.get(store);
  if (existing !== undefined) return existing;

  const pending = (async () => {
    await store.$executeRawUnsafe(CREATE_FTS_SQL);
    await store.$executeRawUnsafe(CREATE_DELETE_TRIGGER_SQL);
    await store.$executeRawUnsafe(CREATE_READABLE_VIEW_SQL);
  })().catch((error: unknown) => {
    ensurePromises.delete(store);
    throw error;
  });
  ensurePromises.set(store, pending);
  return pending;
}

/** 生成下一笔 Prisma migration 前先删掉，避免 migrate dev 把 FTS 当 drift */
export async function dropRagFtsSchema(store: RagStore): Promise<void> {
  await store.$executeRawUnsafe('DROP VIEW IF EXISTS "chunk_fts_readable"');
  await store.$executeRawUnsafe('DROP TRIGGER IF EXISTS "article_chunk_ad"');
  await store.$executeRawUnsafe('DROP TABLE IF EXISTS "chunk_fts"');
  ensurePromises.delete(store);
}

/** 与 termFrequency 同口径：标题 + 标题路径 + 正文 */
export function buildFtsTokens(input: { title: string; headingPath: string; text: string }): string {
  return tokenize(`${input.title}\n${input.headingPath}\n${input.text}`).join(' ');
}

/** 按文章读 FTS 行；verify 与 hash 命中后的补写都用它 */
export async function readFtsRows(
  store: RagStore,
  articleId: string,
): Promise<Array<{ chunkId: string; tokens: string }>> {
  return store.$queryRaw<Array<{ chunkId: string; tokens: string }>>`
    SELECT "chunkId", "tokens" FROM "chunk_fts" WHERE "articleId" = ${articleId}
  `;
}

/** 先按文章清空再写入，调用方必须已在事务里 */
export async function writeFtsRows(
  tx: Prisma.TransactionClient,
  articleId: string,
  rows: ReadonlyArray<{ id: string; tokens: string }>,
): Promise<void> {
  await deleteFtsByArticle(tx, articleId);
  for (const row of rows) {
    await tx.$executeRaw`
      INSERT INTO "chunk_fts"("tokens", "chunkId", "articleId")
      VALUES (${row.tokens}, ${row.id}, ${articleId})
    `;
  }
}

/** 按文章删除 FTS 行；取消发布 / 删除文章都要调用 */
export async function deleteFtsByArticle(tx: Prisma.TransactionClient, articleId: string): Promise<void> {
  await tx.$executeRaw`DELETE FROM "chunk_fts" WHERE "articleId" = ${articleId}`;
}
