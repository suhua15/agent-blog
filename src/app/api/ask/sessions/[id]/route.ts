import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { projectSession } from '@/agent/events/sessionProjection';
import { checkAskSessionOwnership, resolveAskSessionAccess } from '@/agent/session/access';
import { annotateTurnCosts, loadSessionEvents } from '@/agent/session/readModels';

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** GET /api/ask/sessions/[id]：本体列 + 事件日志投影，消息与轨迹同批下发，避免二次读日志 */

export async function GET(
  _request: NextRequest,
  context: RouteContext
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  const { id } = await context.params;

  try {
    // 会话本体只取**自身列**：消息流水改由事件日志投影（07 §6），不再 include 旧表
    const found = await prisma.askSession.findUnique({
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
      },
    });

    // 存在性 + 归属判定（与其余 ask 端点**同一份实现**；本端点的动作是「查看」）
    const access = checkAskSessionOwnership(found, user, { forbiddenMessage: '无权访问此会话' });
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }
    // 判定通过 ⇒ 这一行必然存在（`checkAskSessionOwnership` 把 null 挡在失败分支里了）
    const session = access.session;

    // 取数 + 解析走公共读模型（与 `/events`、后台审计同一份）——**不设体积上界**：
    // 已经落库的历史必须读得出来（2026-10-11 起；那条闸只管装配，见 readModels.ts）
    const events = await loadSessionEvents(id);

    const projection = projectSession(events);
    const turns = await annotateTurnCosts(projection.turns);
    // 压缩证据只取审计行：`compaction/prune` / `start` / `end` 不进界面
    const compactions = events
      .filter((event) => event.type === 'compaction/summary')
      .map((event) => {
        const data = event.data as { turn: number; summarizedTurns: number; shadowedSeqs: number[] };
        return { turn: data.turn, summarizedTurns: data.summarizedTurns, shadowedSeqs: data.shadowedSeqs };
      });

    // 智能标题解析（与列表端点同源：首条提问 → § 小节 → 引用 → 兜底）
    const firstQuestion = projection.turns.find((turn) => turn.question)?.question.trim() ?? '';
    const smartTitle =
      firstQuestion.slice(0, 24) ||
      (session.heading ? `§ ${session.heading}` : session.quote ? session.quote.trim().slice(0, 24) : '问答会话');

    return NextResponse.json({
      session: {
        ...session,
        title: smartTitle,
        totalTokens: projection.usage.totalTokens,
        // 投影三件：轮（带花费）、界面提示、执行轨迹。`messages`（装配用的内容块序列）**不上线** ——
        // 它只喂模型上下文与用量估算，且形状会随压缩方案演进，不该焊进对外契约。
        turns,
        // 「前 N 轮已压缩」分隔行由它驱动（界面只读这一份，不自己猜）
        compactions,
        notices: projection.notices,
        // 轨迹不截断：展示读法不设体积上界（从前靠读模型的会话级字符闸，2026-10-11 起那条闸只管装配）
        steps: projection.steps,
      },
    });
  } catch (error) {
    console.error('[API /api/ask/sessions/[id] GET] 获取会话详情失败:', error);
    return NextResponse.json({ error: '获取会话详情失败' }, { status: 500 });
  }
}

/**
 * DELETE /api/ask/sessions/[id]
 * 删除会话（级联清理所属消息）
 */
export async function DELETE(
  _request: NextRequest,
  context: RouteContext
) {
  const { id } = await context.params;

  try {
    // 存在性 + 归属判定（同一份实现；本端点的动作是「删除」，403 文案跟着动作走）
    const access = await resolveAskSessionAccess(id, { forbiddenMessage: '无权删除此会话' });
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }

    await runWithWriteRetry('askSession.delete', () =>
      prisma.askSession.delete({
        where: { id },
      }),
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[API /api/ask/sessions/[id] DELETE] 删除会话失败:', error);
    return NextResponse.json({ error: '删除会话失败' }, { status: 500 });
  }
}
