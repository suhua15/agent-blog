/**
 * GET / PUT `/api/admin/ask/access`（P0-25 / P0-26）
 * GET：六条闸的当前值 + 代码缺省 + 今日实况（**纯查询、零新写入**）；PUT：整份覆盖保存 ⇒ 被刷时后台一个输入框
 * 就能关注册或停问答。闸的判定在 `src/lib/authLimits/` 与 `src/agent/turns/turnRateLimit.ts`，这里只做「看」与「改」。
 */

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import {
  DEFAULT_GATE_SETTINGS,
  parseAndValidateGateSettings,
  readGateSettings,
  saveGateSettings,
} from '@/lib/authLimits/gateSettings';
import {
  ALL_REQUEST_BUCKET,
  LOGIN_FAILURE_BUCKET_PREFIX,
  LOGIN_FAILURE_LIMIT,
  LOGIN_FAILURE_WINDOW_MS,
  REQUEST_GATE_LIMITS,
} from '@/lib/authLimits/requestGates';
import { SEND_ALL_BUCKETS } from '@/lib/authLimits/sendGates';
import { TURN_RATE_ALL_BUCKET } from '@/agent/turns/turnRateLimit';
import {
  floorToWindowMs,
  HOUR_MS,
  MINUTE_MS,
  readRateWindowCounts,
} from '@/lib/rateWindow';
import { startOfChinaDayMs, toPeriodKey } from '@/agent/quota/periodKey';
import { readFreeBudgetConfig } from '@/agent/quota/budgetSettings';

/** GET：把「现在生效的闸值」与「今天的实况」一起回给后台那一张卡 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问管理后台' }, { status: 403 });
  }

  try {
    const now = Date.now();
    const period = await readFreeBudgetConfig().then((budget) =>
      toPeriodKey(now, budget.periodLength),
    );

    // 五个窗口各读一个桶：请求与问答轮看分钟档，发信看分钟/小时/日三档（与闸的梯子同一顺序）
    const windows = [
      { bucket: ALL_REQUEST_BUCKET, windowStart: floorToWindowMs(now, MINUTE_MS) },
      { bucket: TURN_RATE_ALL_BUCKET, windowStart: floorToWindowMs(now, MINUTE_MS) },
      { bucket: SEND_ALL_BUCKETS.minute, windowStart: floorToWindowMs(now, MINUTE_MS) },
      { bucket: SEND_ALL_BUCKETS.hour, windowStart: floorToWindowMs(now, HOUR_MS) },
      { bucket: SEND_ALL_BUCKETS.day, windowStart: startOfChinaDayMs(now) },
    ];

    const [gates, counts, todayNewUsers, lockedAccounts, exhaustedAccounts] = await Promise.all([
      readGateSettings(),
      readRateWindowCounts(windows, prisma),
      // 今日新账号数 = 今日激活数（User 行只在激活那刻建，见 `activationQuota.ts`）；游客桩行不算
      prisma.user.count({
        where: { createdAt: { gte: new Date(startOfChinaDayMs(now)) }, role: { not: 'guest' } },
      }),
      // 当前被失败锁锁住的账号：本格的失败桶里已达上限的那些
      prisma.rateWindow.count({
        where: {
          bucket: { startsWith: LOGIN_FAILURE_BUCKET_PREFIX },
          windowStart: new Date(floorToWindowMs(now, LOGIN_FAILURE_WINDOW_MS)),
          count: { gte: LOGIN_FAILURE_LIMIT },
        },
      }),
      prisma.askUserQuota.count({
        where: { period, exhaustedAt: { not: null }, user: { role: { not: 'guest' } } },
      }),
    ]);

    return NextResponse.json({
      ok: true,
      gates,
      defaults: DEFAULT_GATE_SETTINGS,
      // 请求级闸是常量、不进 `Setting`：下发只为让界面把梯子显示全（本分钟请求数要对得上它的上限）
      requestLimits: REQUEST_GATE_LIMITS,
      usage: {
        /** 本分钟全站请求（五条 auth 端点合计） */
        minuteRequests: counts.get(ALL_REQUEST_BUCKET) ?? 0,
        /** 本分钟全站问答轮数（含被闸拒掉的那些）；它的上限是**每账号** `turnsPerMinute`，故这里不给分母 */
        minuteTurns: counts.get(TURN_RATE_ALL_BUCKET) ?? 0,
        /** 本分钟 / 本小时 / 今日真发出的信（发信闸只计成功 ⇒ 这三个数就是实际发信量） */
        minuteSends: counts.get(SEND_ALL_BUCKETS.minute) ?? 0,
        hourSends: counts.get(SEND_ALL_BUCKETS.hour) ?? 0,
        todaySends: counts.get(SEND_ALL_BUCKETS.day) ?? 0,
        todayNewUsers,
        lockedAccounts,
        exhaustedAccounts,
        period,
      },
    });
  } catch (error) {
    console.error('[API /api/admin/ask/access GET] 读取失败:', error);
    return NextResponse.json({ ok: false, msg: '读取准入与发信数据失败' }, { status: 500 });
  }
}

/** PUT：整份覆盖（校验 → 写六行 `Setting` → 留痕）；返回落库后的闸值，界面照它刷新 */
export async function PUT(request: Request) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const validation = parseAndValidateGateSettings(body);
  if (!validation.ok) {
    return NextResponse.json(
      { ok: false, msg: '闸值校验失败', problems: validation.problems },
      { status: 400 },
    );
  }

  try {
    await saveGateSettings(validation.settings, admin);
    return NextResponse.json({ ok: true, gates: validation.settings });
  } catch (error) {
    console.error('[API /api/admin/ask/access PUT] 保存失败:', error);
    return NextResponse.json({ ok: false, msg: '保存闸值失败' }, { status: 500 });
  }
}
