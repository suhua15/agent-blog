import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import { parseSessionEventRows } from '@/agent/events/sessionEvents';
import { projectSession } from '@/agent/events/sessionProjection';
import { buildSessionMessageRows, SESSION_EVENT_ROW_SELECT } from '@/agent/session/readModels';

/**
 * GET /api/admin/ask/sessions
 * 全站用户问答列表检索与分页（管理员只读审计）
 * Query: ?search=&mode=&page=1&limit=20
 */
export async function GET(request: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search')?.trim() || '';
    const mode = searchParams.get('mode')?.trim() || '';
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
    const limit = Math.min(50, Math.max(5, parseInt(searchParams.get('limit') || '20', 10)));
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = { user: { role: { not: 'guest' } } };

    if (mode && ['free', 'own', 'mixed'].includes(mode)) {
      where.mode = mode;
    }

    if (search) {
      where.OR = [
        { articleTitle: { contains: search } },
        { heading: { contains: search } },
        { quote: { contains: search } },
        { user: { name: { contains: search } } },
        { user: { email: { contains: search } } },
        {
          messages: {
            some: {
              content: { contains: search },
            },
          },
        },
      ];
    }

    const [total, sessions] = await Promise.all([
      prisma.askSession.count({ where }),
      prisma.askSession.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          userId: true,
          articleId: true,
          articleSlug: true,
          articleTitle: true,
          heading: true,
          quote: true,
          mode: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: { id: true, name: true, email: true },
          },
          // ⚠️ 列表里的「消息数 / token / 花费 / 标题」全部改由**事件日志的投影**算（2026-09-21）：
          //    `AskMessage` 已随迁移删除，那几列不再存在。
          //    刻意用**与详情端点同一对函数**（`projectSession` + `buildSessionMessageRows`）：
          //    另写一套「轻量聚合」就是同一事实两套规则，迟早对不上（而这是审计页面）。
          events: {
            orderBy: { seq: 'asc' },
            // 字段白名单与三条读端点**同一份**：加列时只回答一次「给不给前端」
            select: SESSION_EVENT_ROW_SELECT,
          },
        },
      }),
    ]);

    const formatted = await Promise.all(
      sessions.map(async (s) => {
        const events = parseSessionEventRows(s.events);
        const messageRows = await buildSessionMessageRows(projectSession(events), s.id);

        const messageCount = messageRows.length;
        const totalTokens = messageRows.reduce(
          (sum, message) => sum + Number(message.inputTokens ?? 0) + Number(message.outputTokens ?? 0),
          0,
        );
        const totalCostMicro = messageRows.reduce(
          (sum, message) => sum + Number(message.costCnyMicro ?? 0),
          0,
        );

        const firstUserMessage = messageRows.find((message) => message.role === 'user');
        const smartTitle =
          String(firstUserMessage?.content ?? '').trim().slice(0, 30) ||
          (s.heading ? `§ ${s.heading}` : s.quote ? s.quote.trim().slice(0, 30) : '问答会话');

        return {
          id: s.id,
          title: smartTitle,
          user: s.user,
          articleTitle: s.articleTitle,
          articleSlug: s.articleSlug,
          heading: s.heading,
          quote: s.quote,
          mode: s.mode,
          messageCount,
          totalTokens,
          totalCostMicro,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        };
      }),
    );

    return NextResponse.json({
      ok: true,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      sessions: formatted,
    });
  } catch (error) {
    console.error('[API /api/admin/ask/sessions GET] 查询全站会话失败:', error);
    return NextResponse.json({ ok: false, msg: '获取会话列表失败' }, { status: 500 });
  }
}
