import type { PrismaClient } from '@/generated/prisma/client';

/** 检索侧只依赖块表、向量缓存、配置与 raw SQL */
export type RagStore = Pick<
  PrismaClient,
  'articleChunk' | 'textEmbedding' | 'setting' | '$executeRaw' | '$executeRawUnsafe' | '$queryRaw'
>;

/** 索引侧额外需要文章表与事务 */
export type RagIndexStore = RagStore & Pick<PrismaClient, 'article' | '$transaction'>;
