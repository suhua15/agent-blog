import { NextRequest, NextResponse } from 'next/server';
import { getAdminUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { formatDateTime } from '@/lib/utils/format';
import { toPeriodKey } from '@/agent/quota/periodKey';
import { readFreeBudgetConfig } from '@/agent/quota/budgetSettings';
import { readGuestBudgetConfig } from '@/agent/quota/guestBudget';
import { guestDayKey, readGuestDailyUsedTokens } from '@/agent/quota/guestDailyBudget';

/**
 * GET /api/admin/guests
 * 游客列表（只读）：IP / 归属地 / 名字 / 首次与最近访问 / 本月已用 / 会话数 + 今日全站用量。
 * Query: ?search=&page=1&limit=20（按名字或 IP 搜索）
 */
export async function GET(request: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search')?.trim() || '';
    const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10));
    const limit = Math.min(50, Math.max(5, Number.parseInt(searchParams.get('limit') || '20', 10)));
    const skip = (page - 1) * limit;

    const where = search
      ? { OR: [{ name: { contains: search } }, { ip: { contains: search } }] }
      : {};

    const budgetConfig = await readFreeBudgetConfig();
    const guestBudget = await readGuestBudgetConfig();
    const period = toPeriodKey(Date.now(), budgetConfig.periodLength);
    const todayUsedTokens = await readGuestDailyUsedTokens(guestDayKey(Date.now()));

    const [total, rows] = await Promise.all([
      prisma.guestVisitor.count({ where }),
      prisma.guestVisitor.findMany({
        where,
        orderBy: { lastSeenAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          userId: true,
          name: true,
          ip: true,
          country: true,
          province: true,
          city: true,
          createdAt: true,
          lastSeenAt: true,
        },
      }),
    ]);

    const userIds = rows.map((row) => row.userId);
    const [sessionCounts, quotas] = userIds.length
      ? await Promise.all([
          prisma.askSession.groupBy({
            by: ['userId'],
            where: { userId: { in: userIds } },
            _count: { _all: true },
          }),
          prisma.askUserQuota.findMany({
            where: { userId: { in: userIds }, period },
            select: { userId: true, usedFreeTokens: true, limitTokens: true },
          }),
        ])
      : [[], []];

    const sessionCountByUser = new Map(sessionCounts.map((row) => [row.userId, row._count._all]));
    const quotaByUser = new Map(quotas.map((row) => [row.userId, row]));

    return NextResponse.json({
      guests: rows.map((row) => {
        const quota = quotaByUser.get(row.userId);
        const region = [row.country, row.province, row.city].filter(Boolean).join(' / ');
        return {
          id: row.id,
          name: row.name,
          ip: row.ip,
          region: region || null,
          createdAt: formatDateTime(row.createdAt),
          lastSeenAt: formatDateTime(row.lastSeenAt),
          usedTokens: quota?.usedFreeTokens ?? 0,
          limitTokens: quota?.limitTokens ?? guestBudget.tokensPerPeriod,
          sessionCount: sessionCountByUser.get(row.userId) ?? 0,
        };
      }),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      todayUsedTokens,
      dailyTokens: guestBudget.dailyTokens,
    });
  } catch (error) {
    console.error('[API /api/admin/guests GET] 查询失败:', error);
    return NextResponse.json({ ok: false, msg: '查询游客列表失败' }, { status: 500 });
  }
}
