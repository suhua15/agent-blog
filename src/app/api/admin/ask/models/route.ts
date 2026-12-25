import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { getAdminUser } from '@/lib/auth';
import { toAdminModelView } from '@/agent/models/adminModelView';
import { sealModelKey } from '@/agent/models/apiKey';

/**
 * GET /api/admin/ask/models
 * 获取所有免费模型池配置列表（按 sort 降序、创建时间升序）
 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问' }, { status: 403 });
  }

  try {
    const models = await prisma.askFreeModel.findMany({
      orderBy: [{ sort: 'desc' }, { createdAt: 'asc' }],
    });

    return NextResponse.json({ ok: true, models: models.map(toAdminModelView) });
  } catch (error) {
    console.error('[API /api/admin/ask/models GET] 查询失败:', error);
    return NextResponse.json({ ok: false, msg: '获取模型列表失败' }, { status: 500 });
  }
}

/**
 * POST /api/admin/ask/models
 * 创建新免费模型配置条目
 */
export async function POST(request: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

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
    } = body;

    if (!displayName?.trim() || !apiModel?.trim()) {
      return NextResponse.json(
        { ok: false, msg: '展示名称与 API 模型代号不能为空' },
        { status: 400 }
      );
    }

    const plaintextKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!plaintextKey) {
      return NextResponse.json({ ok: false, msg: '模型 Key 不能为空' }, { status: 400 });
    }

    let apiKeyEnc: string;
    try {
      apiKeyEnc = sealModelKey(plaintextKey);
    } catch (error) {
      console.error('[API /api/admin/ask/models POST] 加密失败:', error);
      return NextResponse.json(
        { ok: false, msg: '服务端未配置 ASK_MODEL_SECRET，无法加密保存模型 Key' },
        { status: 500 }
      );
    }

    const created = await runWithWriteRetry('askModel.create', () =>
      prisma.askFreeModel.create({
        data: {
          displayName: displayName.trim(),
          apiModel: apiModel.trim(),
          apiKeyEnc,
          baseUrl: baseUrl?.trim() || null,
          provider: provider?.trim() || 'custom',
          monthlyCapTokens: Number(monthlyCapTokens) > 0 ? Math.floor(Number(monthlyCapTokens)) : 10000000,
          sort: typeof sort === 'number' ? sort : 10,
          enabled: typeof enabled === 'boolean' ? enabled : true,
        },
      }),
    );

    return NextResponse.json({ ok: true, model: toAdminModelView(created) });
  } catch (error) {
    console.error('[API /api/admin/ask/models POST] 创建失败:', error);
    return NextResponse.json({ ok: false, msg: '创建模型条目失败' }, { status: 500 });
  }
}
