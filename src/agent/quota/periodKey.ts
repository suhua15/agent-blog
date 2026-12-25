/**
 * 免费额度的**周期键**（东八区）—— 惰性重置的全部实现。
 *
 * 每次请求进门算一次：键变了，`(userId, period)` 的 upsert 就建出新的一行、额度自动回满；
 * 键没变就复用同一行。**没有定时任务、没有重置语句。**
 *
 * - `month` → `2026-10`（自然月）
 * - `week`  → `2026-W42-1012/1018`（ISO 周，尾部是**周一 / 周日**的月日；`W` 前面的年份是 ISO 周年，
 *   所以跨年那一周会长成 `2026-W53-1228/0103` —— 日期末尾落到下一个日历年是正常的）
 *
 * 口径与 `src/agent/tool/shared/usage.ts` 的 `getToolUsageDay` 同源：站点与用户都在国内，
 * 「这个月 / 这一周」指的是用户理解的月与周 —— 是产品口径，不是技术细节，
 * 所以**用固定东八区偏移算，不看服务器时区**（部署机多半是 UTC，用它会和用户的日界差 8 小时）。
 */

import type { PeriodLength } from '@/agent/quota/budget';

/** 东八区固定偏移 */
const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** `月日`（如 `1012`）—— 周键尾部的区间用它，一眼看出这一周从哪天到哪天 */
function monthDay(date: Date): string {
  return `${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
}

/** 周一 = 0 … 周日 = 6（`Date` 的星期天是 0，这里换算成 ISO 口径） */
function isoDayNumber(date: Date): number {
  return (date.getUTCDay() + 6) % 7;
}

/**
 * 周期键。
 *
 * @param now 毫秒时间戳，**传请求发起时刻**（注入形态：边界要靠断言，不能靠等）
 * @param periodLength 周期长度（配置枚举）
 */
export function toPeriodKey(now: number, periodLength: PeriodLength): string {
  // 挪到东八区之后一律用 `getUTC*` 读 —— 读出来就是东八区的本地字段（中国无夏令时，加减毫秒安全）
  const china = new Date(now + CHINA_OFFSET_MS);

  if (periodLength === 'month') {
    return `${china.getUTCFullYear()}-${pad2(china.getUTCMonth() + 1)}`;
  }

  // ISO 周：以「本周周四」定年与周号 —— 周四必落在本 ISO 周所属的年份里（ISO 8601 的定义）
  const thursday = new Date(china.getTime() + (3 - isoDayNumber(china)) * DAY_MS);
  const isoYear = thursday.getUTCFullYear();

  // 1 月 4 日必属第 1 周；把它所在周的周四当基准，与本周周四的整周差即周号
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const week1Thursday = new Date(jan4.getTime() + (3 - isoDayNumber(jan4)) * DAY_MS);
  const week = Math.round((thursday.getTime() - week1Thursday.getTime()) / (7 * DAY_MS)) + 1;

  const monday = new Date(thursday.getTime() - 3 * DAY_MS);
  const sunday = new Date(thursday.getTime() + 3 * DAY_MS);

  return `${isoYear}-W${pad2(week)}-${monthDay(monday)}/${monthDay(sunday)}`;
}

/**
 * 东八区「今天 0 点」的毫秒时刻 —— 按**自然日**分桶的限流闸（P0-25 的激活名额 / 全站发信日档）用它当窗口起点。
 * 与 `toPeriodKey` 同一口径：站点与用户都在国内，「今天」是用户理解的今天，所以固定 +8 算、不看服务器时区。
 *
 * @param now 毫秒时间戳（注入形态，便于断言日界）
 */
export function startOfChinaDayMs(now: number = Date.now()): number {
  return Math.floor((now + CHINA_OFFSET_MS) / DAY_MS) * DAY_MS - CHINA_OFFSET_MS;
}
