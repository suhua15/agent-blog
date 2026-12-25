import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import { toAdminModelView } from '@/agent/models/adminModelView';
import { sealModelKey } from '@/agent/models/apiKey';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * PATCH /api/admin/ask/models/[id]
 * 更新指定免费模型条目配置或重置月度用量
 */
export async function PATCH(
  request: NextRequest,
  context: RouteContext
) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const { id } = await context.params;

  try {
    const body = await request.json().catch(() => ({}));
    const {
      displayName,
      apiModel,
      apiKey,
      baseUrl,
      provider,
      monthlyCapTokens,
      sort,
      enabled,
      resetUsage,
    } = body;

    const data: Record<string, unknown> = {};

    if (typeof displayName === 'string' && displayName.trim()) data.displayName = displayName.trim();
    if (typeof apiModel === 'string' && apiModel.trim()) data.apiModel = apiModel.trim();
    if (baseUrl !== undefined) data.baseUrl = baseUrl?.trim() || null;
    if (typeof provider === 'string' && provider.trim()) data.provider = provider.trim();
    if (monthlyCapTokens !== undefined && Number(monthlyCapTokens) > 0) {
      data.monthlyCapTokens = Math.floor(Number(monthlyCapTokens));
    }
    if (typeof sort === 'number') data.sort = sort;
    if (typeof enabled === 'boolean') data.enabled = enabled;
    if (resetUsage === true) data.monthlyUsedTokens = 0;

    // 留空 = 不改动已存的 Key。填了就重封一次 —— 密文自带版本前缀，这一步顺带完成主密钥轮换的迁移
    const plaintextKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (plaintextKey) {
      try {
        data.apiKeyEnc = sealModelKey(plaintextKey);
      } catch (error) {
        console.error('[API /api/admin/ask/models/[id] PATCH] 加密失败:', error);
        return NextResponse.json(
          { ok: false, msg: '服务端未配置 ASK_MODEL_SECRET，无法加密保存模型 Key' },
          { status: 500 }
        );
      }
    }

    const updated = await runWithWriteRetry('askModel.update', () =>
      prisma.askFreeModel.update({
        where: { id },
        data,
      }),
    );

    return NextResponse.json({ ok: true, model: toAdminModelView(updated) });
  } catch (error) {
    console.error('[API /api/admin/ask/models/[id] PATCH] 更新失败:', error);
    return NextResponse.json({ ok: false, msg: '更新模型配置失败' }, { status: 500 });
  }
}

/**
 * DELETE /api/admin/ask/models/[id]
 * 删除指定免费模型条目
 */
export async function DELETE(
  _request: NextRequest,
  context: RouteContext
) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const { id } = await context.params;

  try {
    await runWithWriteRetry('askModel.delete', () =>
      prisma.askFreeModel.delete({
        where: { id },
      }),
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[API /api/admin/ask/models/[id] DELETE] 删除失败:', error);
    return NextResponse.json({ ok: false, msg: '删除模型失败' }, { status: 500 });
  }
}
