import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import {
  loadRagEmbeddingConfig,
  RagEmbeddingConfigError,
  resolveRagEmbeddingApiKey,
} from '@/agent/rag/embedding/config';
import {
  createDashScopeClient,
  EmbeddingRequestError,
} from '@/agent/rag/embedding/dashscopeClient';

/** POST：用已保存的配置发一条测试文本，5 秒超时、不重试。 */
export async function POST() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  try {
    const config = await loadRagEmbeddingConfig(prisma);
    const apiKey = resolveRagEmbeddingApiKey(config);
    if (apiKey === null) {
      return NextResponse.json({ ok: false, msg: '尚未保存 embedding Key' }, { status: 400 });
    }

    const client = createDashScopeClient({
      baseUrl: config.baseUrl,
      model: config.model,
      dimensions: config.dimensions,
      apiKey,
      timeoutMs: 5_000,
      retry: false,
    });
    const startedAtMs = Date.now();
    const vectors = await client.embed(['RAG embedding check'], 'query');

    return NextResponse.json({
      ok: true,
      provider: config.provider,
      model: config.model,
      dimensions: config.dimensions,
      latencyMs: Date.now() - startedAtMs,
      vectorLength: vectors[0]?.length ?? 0,
    });
  } catch (error) {
    if (error instanceof RagEmbeddingConfigError) {
      return NextResponse.json({ ok: false, code: error.code, msg: error.message }, { status: 400 });
    }
    if (error instanceof EmbeddingRequestError) {
      console.error('[API /api/admin/ask/embedding/check POST] 调用失败:', error.code);
      return NextResponse.json(
        { ok: false, code: error.code, msg: `embedding 测试失败：${error.code}` },
        { status: 502 },
      );
    }
    console.error('[API /api/admin/ask/embedding/check POST] 未知失败:', error);
    return NextResponse.json({ ok: false, msg: 'embedding 测试失败' }, { status: 500 });
  }
}
