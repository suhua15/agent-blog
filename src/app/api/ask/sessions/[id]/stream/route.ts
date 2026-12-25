import type { NextRequest } from 'next/server';
import { handleAskStream } from '@/agent/stream/handleAskStream';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/ask/sessions/[id]/stream
 * 免费额度流式问答入口（薄路由）
 *
 * 完整编排（鉴权 / 组装上下文 / 预检路由 / 创建帧流）在 `handleAskStream`。
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const { id: sessionId } = await context.params;
  return handleAskStream({ request, sessionId });
}
