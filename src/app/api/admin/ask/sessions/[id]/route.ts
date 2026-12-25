import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import { projectSession } from '@/agent/events/sessionProjection';
import { buildSessionMessageRows, loadSessionEvents } from '@/agent/session/readModels';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/admin/ask/sessions/[id]
 * 管理员获取单个问答会话详情与完整消息流水（用于只读审计）
 */
export async function GET(
  _request: NextRequest,
  context: RouteContext
) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问' }, { status: 403 });
  }

  const { id } = await context.params;

  try {
    // 会话本体 + 归属人只取自身列；消息与轨迹改由**事件日志**投影（07 §6），不再 include 旧表。
    // ⚠️ 不复用面向用户的 `GET /ask/sessions/[id]` —— 它按会话**所有者**鉴权，
    // 管理员读别人的会话会被 403；「管理员能读」这件事只有这条路由能表达。
    const session = await prisma.askSession.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        articleId: true,
        articleSlug: true,
        articleTitle: true,
        quote: true,
        heading: true,
        mode: true,
        eventFormatVersion: true,
        createdAt: true,
        updatedAt: true,
        user: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    if (!session) {
      return NextResponse.json({ ok: false, msg: '会话不存在' }, { status: 404 });
    }

    // 取数 + 解析走公共读模型（与面向用户的读端点**同一份**）——**不设体积上界**：
    // 审计要能看完整条日志（2026-10-11 起；那条闸只管装配，见 readModels.ts）
    const events = await loadSessionEvents(id);

    const projection = projectSession(events);
    // 压缩证据只取审计行（与前台详情同一份）：`prune` / `start` / `end` 不进界面
    const compactions = events
      .filter((event) => event.type === 'compaction/summary')
      .map((event) => {
        const data = event.data as { turn: number; summarizedTurns: number; shadowedSeqs: number[] };
        return { turn: data.turn, summarizedTurns: data.summarizedTurns, shadowedSeqs: data.shadowedSeqs };
      });

    // 后台审计仍用**消息行**形状（`buildSessionMessageRows`）：这里要的是「一行一条消息」的
    // 扁平结构。面向用户的详情端点已改为直接交付投影（`annotateTurnCosts` + 轮/提示/步），
    // 2026-09-26 起面向用户的 `/steps` 读端点已删除 —— 轨迹随详情一起下发。
    return NextResponse.json({
      ok: true,
      session: {
        ...session,
        messages: await buildSessionMessageRows(projection, id),
        // 轨迹直接用投影的 `steps`（形状 = `AgentStepEvent`），与前台详情端点同一份投影。
        // 不截断：轨迹是「一次拉全」的用法，展示读法不设体积上界（2026-10-11 起）。
        steps: projection.steps,
        compactions,
      },
    });
  } catch (error) {
    console.error('[API /api/admin/ask/sessions/[id] GET] 查询单会话审计失败:', error);
    return NextResponse.json({ ok: false, msg: '获取会话详情失败' }, { status: 500 });
  }
}
