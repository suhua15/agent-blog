import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import { resolveModelApiKey } from '@/agent/models/apiKey';
import { resolveChannelBaseUrl } from '@/agent/models/router';
import { probeChannel } from '@/agent/models/probeChannel';

/**
 * POST /api/admin/ask/models/probe
 * 用表单当前值打一次上游，回答「能不能连通、鉴权过不过」
 *
 * 与真实调用共用同一条 baseUrl 解析（`resolveChannelBaseUrl`）；探测本身只读响应头。
 */
export async function POST(request: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const rawBody = await request.json().catch(() => ({}));
  const body =
    rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const apiModel = typeof body.apiModel === 'string' ? body.apiModel.trim() : '';
  if (!apiModel) {
    return NextResponse.json({ ok: false, msg: 'API 模型标识不能为空' }, { status: 400 });
  }

  const modelId = typeof body.id === 'string' ? body.id : '';
  const stored = modelId
    ? await prisma.askFreeModel.findUnique({ where: { id: modelId } })
    : null;
  if (modelId && !stored) {
    return NextResponse.json({ ok: false, msg: '模型条目不存在' }, { status: 404 });
  }

  // 表单里新填的 Key 优先（未保存也能测）；留空才回落到已存的密文
  const typedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const apiKey = typedKey || (stored ? resolveModelApiKey(stored) : null);
  if (!apiKey) {
    return NextResponse.json(
      { ok: false, msg: '缺少模型 Key：请先填写，或先保存已存在的 Key' },
      { status: 400 },
    );
  }

  const provider =
    (typeof body.provider === 'string' && body.provider.trim()) ||
    stored?.provider ||
    'custom';
  // 表单总会带 baseUrl（空串 = 清空）；字段缺席时才用库里那条
  const baseUrl =
    typeof body.baseUrl === 'string'
      ? body.baseUrl.trim() || null
      : stored?.baseUrl ?? null;
  const baseUrlResolved = resolveChannelBaseUrl({ provider, baseUrl });
  if (!/^https?:\/\//i.test(baseUrlResolved)) {
    return NextResponse.json(
      { ok: false, msg: 'Base URL 必须是 http(s):// 开头的完整地址' },
      { status: 400 },
    );
  }

  return NextResponse.json(
    await probeChannel({ apiKey, apiModel, baseUrl: baseUrlResolved }),
  );
}
