import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import {
  saveRagEmbeddingConfig,
  toRagEmbeddingAdminView,
  type RagEmbeddingInput,
} from '@/agent/rag/embedding/adminConfig';
import {
  loadRagEmbeddingConfig,
  RagEmbeddingConfigError,
} from '@/agent/rag/embedding/config';
import { readReindexJob } from '@/agent/rag/indexing/reindexJob';
import { readEmbeddingProviderHealth } from '@/agent/rag/embedding/providerHealth';

/** 索引状态与后台卡片同源：块数、已向量化、待向量化、待重建。 */
async function readEmbeddingStatus() {
  const [publishedArticles, chunks, vectorizedChunks, missingVectors, staleArticles] =
    await Promise.all([
      prisma.article.count({ where: { published: true } }),
      prisma.articleChunk.count(),
      prisma.articleChunk.count({ where: { embeddingHash: { not: null } } }),
      prisma.articleChunk.count({ where: { embeddingHash: null } }),
      prisma.article.count({ where: { published: true, ragIndexBuildHash: null } }),
    ]);
  return { publishedArticles, chunks, vectorizedChunks, missingVectors, staleArticles };
}

/** GET：配置 + 索引状态；Key 只回掩码。 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问管理后台' }, { status: 403 });
  }

  try {
    const config = await loadRagEmbeddingConfig(prisma);
    return NextResponse.json({
      ok: true,
      config: toRagEmbeddingAdminView(config),
      status: await readEmbeddingStatus(),
      job: readReindexJob(),
      providerHealth: readEmbeddingProviderHealth(),
    });
  } catch (error) {
    console.error('[API /api/admin/ask/embedding GET] 读取失败:', error);
    return NextResponse.json({ ok: false, msg: '读取 embedding 配置失败' }, { status: 500 });
  }
}

/** PUT：整份保存；空 Key 保留旧 Key，启用时必须有 Key。 */
export async function PUT(request: Request) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  try {
    const saved = await runWithWriteRetry('ragEmbedding.save', () =>
      saveRagEmbeddingConfig(prisma, body as RagEmbeddingInput),
    );
    return NextResponse.json({
      ok: true,
      config: toRagEmbeddingAdminView(saved.config),
      requiresFullReindex: saved.requiresFullReindex,
      status: await readEmbeddingStatus(),
      job: readReindexJob(),
      providerHealth: readEmbeddingProviderHealth(),
    });
  } catch (error) {
    if (error instanceof RagEmbeddingConfigError) {
      return NextResponse.json({ ok: false, code: error.code, msg: error.message }, { status: 400 });
    }
    console.error('[API /api/admin/ask/embedding PUT] 保存失败:', error);
    return NextResponse.json(
      { ok: false, msg: '保存失败，请检查服务端主密钥 ASK_MODEL_SECRET' },
      { status: 500 },
    );
  }
}
