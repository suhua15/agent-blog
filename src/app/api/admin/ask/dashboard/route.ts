import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import { calculateModelCostMicro } from '@/agent/upstream/pricing';
import { getPricingTable } from '@/agent/upstream/pricingStore';
import { resolveModelApiKey } from '@/agent/models/apiKey';

function dayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** 走势的日期键（`MM-DD`，与界面横轴标签同口径） */
function dayKey(date: Date): string {
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 事件内容解析：坏 JSON 一律当「这行不算」（统计偏差比崩溃好，但也不许瞎猜） */
function safeParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * GET /api/admin/ask/dashboard
 * 问答大盘聚合数据（双重鉴权：proxy + getAdminUser）
 * 返回：4 张 KPI 统计卡、模式分布、近 7 日趋势、免费模型池容量监控
 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问管理后台' }, { status: 403 });
  }

  try {
    const now = new Date();
    const startOfToday = dayStart(now);
    const startOf6dAgo = new Date(startOfToday);
    startOf6dAgo.setDate(startOfToday.getDate() - 6);

    // 1. 基础指标并发聚合
    const [
      totalSessions,
      freeSessions,
      ownSessions,
      mixedSessions,
      models,
      distinctUsers,
      messageEvents,
    ] = await Promise.all([
      prisma.askSession.count(),
      prisma.askSession.count({ where: { mode: 'free' } }),
      prisma.askSession.count({ where: { mode: 'own' } }),
      prisma.askSession.count({ where: { mode: 'mixed' } }),
      prisma.askFreeModel.findMany({
        orderBy: [{ sort: 'desc' }, { createdAt: 'asc' }],
      }),
      prisma.askSession.findMany({
        select: { userId: true },
        distinct: ['userId'],
      }),
      // 消息类事件一次拉全，剩下的聚合在内存里做（07 §6：统计口径与界面同源，都从日志投影）。
      // ⚠️ 这是**全表扫**：本地没问题，量大了要按 P3 的汇总缓存改（那份缓存可丢弃、可重算）
      prisma.askSessionEvent.findMany({
        where: { type: { in: ['user/message', 'assistant/message', 'app/notice'] } },
        select: { id: true, time: true, type: true, data: true },
      }),
    ]);

    const pricingTable = await getPricingTable();
    let totalMessages = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCostCnyMicro = 0;

    /** 近 7 日走势的逐日桶（与从前同口径：`count` = 消息条数，`tokens` 只由 assistant 贡献） */
    const trendMap = new Map<string, { count: number; tokens: number }>();
    for (let i = 0; i < 7; i++) {
      const d = new Date(startOf6dAgo);
      d.setDate(startOf6dAgo.getDate() + i);
      trendMap.set(dayKey(d), { count: 0, tokens: 0 });
    }

    for (const row of messageEvents) {
      const data = safeParseJson(row.data) as {
        usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
        message?: { source?: { model?: string } };
      } | null;
      if (!data) continue;

      totalMessages += 1;

      const usage = data.usage;
      const inputTokens = usage?.inputTokens ?? 0;
      const outputTokens = usage?.outputTokens ?? 0;
      if (usage) {
        totalInputTokens += inputTokens;
        totalOutputTokens += outputTokens;
        // 费用按**该事件发生时刻**的价格算（分峰/闲时两档差 2 倍，不能用当前时刻）
        const model = data.message?.source?.model;
        if (model) {
          totalCostCnyMicro +=
            calculateModelCostMicro(
              model,
              inputTokens,
              outputTokens,
              usage.cacheReadTokens ?? 0,
              new Date(row.time),
              pricingTable,
            ).costCnyMicro ?? 0;
        }
      }

      const entry = trendMap.get(dayKey(new Date(row.time)));
      if (entry) {
        entry.count += 1;
        entry.tokens += inputTokens + outputTokens;
      }
    }

    const totalTokens = totalInputTokens + totalOutputTokens;
    const activeUsersCount = distinctUsers.length;

    // 2. 近 7 日问答调用量走势
    const trend = Array.from(trendMap.entries()).map(([date, data]) => ({
      date,
      count: data.count,
      tokens: data.tokens,
    }));

    // 3. 模型池容量消耗状态
    const modelsStatus = models.map((m) => {
      const usagePercent = m.monthlyCapTokens > 0
        ? Math.min(100, Math.round((m.monthlyUsedTokens / m.monthlyCapTokens) * 100))
        : 0;
      return {
        id: m.id,
        displayName: m.displayName,
        apiModel: m.apiModel,
        provider: m.provider,
        monthlyUsedTokens: m.monthlyUsedTokens,
        monthlyCapTokens: m.monthlyCapTokens,
        usagePercent,
        enabled: m.enabled,
        apiKeyConfigured: Boolean(resolveModelApiKey(m)),
      };
    });

    return NextResponse.json({
      ok: true,
      stats: {
        totalSessions,
        totalMessages,
        totalTokens,
        totalCostCnyMicro,
        activeUsersCount,
        modeDistribution: {
          free: freeSessions,
          own: ownSessions,
          mixed: mixedSessions,
        },
      },
      trend,
      models: modelsStatus,
    });
  } catch (error) {
    console.error('[API /api/admin/ask/dashboard GET] 聚合大盘数据失败:', error);
    return NextResponse.json({ ok: false, msg: '获取问答大盘数据失败' }, { status: 500 });
  }
}
