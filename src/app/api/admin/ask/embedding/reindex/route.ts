import { after, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import { fillMissingEmbeddings } from '@/agent/rag/indexing/fillMissingEmbeddings';
import { reindexAll } from '@/agent/rag/indexing/reindex';
import {
  beginReindexJob,
  finishReindexJob,
  updateReindexJob,
} from '@/agent/rag/indexing/reindexJob';

/** POST：提交后台全量重建；先处理全部已发布文章，再补缺失向量。 */
export async function POST() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  if (!beginReindexJob()) {
    return NextResponse.json({ ok: false, msg: '已有重建任务在后台运行' }, { status: 409 });
  }

  after(async () => {
    try {
      const summary = await reindexAll(prisma, {
        onProgress: (progress) =>
          updateReindexJob({
            totalArticles: progress.totalArticles,
            processedArticles: progress.processedArticles,
          }),
      });
      updateReindexJob({ phase: 'embedding' });
      const embeddings = await fillMissingEmbeddings(
        prisma,
        undefined,
        (progress) =>
          updateReindexJob({
            totalChunks: progress.totalChunks,
            processedChunks: progress.processedChunks,
            embeddedChunks: progress.embeddedChunks,
            failedChunks: progress.failedChunks,
          }),
      );
      console.log('[RAG] 后台重建完成:', { ...summary, ...embeddings });
      // skipped 与「跑完 0 个」要分开：前者是没开语义检索/Key 不可用，卡片必须说出来，不能显示成重建成功
      finishReindexJob(
        embeddings.skipped ? 'embedding-skipped' : embeddings.failedChunks > 0 ? 'failed' : 'done',
      );
    } catch (error) {
      console.error('[API /api/admin/ask/embedding/reindex POST] 后台重建失败:', error);
      finishReindexJob('failed');
    }
  });

  return NextResponse.json({ ok: true, submitted: true });
}
