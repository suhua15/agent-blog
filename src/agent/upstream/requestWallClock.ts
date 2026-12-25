/**
 * **单个上游请求**的三档时间预算：到点中断这次调用，但照常收尾（关轮 + 结算 + 释放持有）。
 * ⚠️ 是「单个请求」不是「一轮」：接循环后一轮 = 多次调用，整轮那层是 `loopGuards` 的 `maxWallClockMs`。
 * 本文件只 import 那一条常量（判废线从它派生）—— 别再加别的依赖，它要保持「谁都能引」。
 */
import { DEFAULT_AGENT_STRUCTURAL_LIMITS } from '@/agent/loop/loopGuards';

export interface WallClockBudgets {
  firstEventMs: number;
  idleMs: number;
  totalMs: number;
}

/**
 * 一篇文章问答最多生成多久（含首字等待、思考与正文）—— 这是**产品线**（读者愿意等多久），
 * **不是**从 token 上限反推的。⚠️ 判废线与会话闸 TTL **不从它派生**，那条链在
 * `loopGuards.maxWallClockMs`（整轮）→ `TURN_LIVENESS_TIMEOUT_MS`。
 */
export const UPSTREAM_REQUEST_MAX_WALL_CLOCK_MS = 60_000;

/** 首事件的等待上限（首字 / 首个 SSE 事件）：读者刚点完发送，这么久没动静就该报错 */
export const UPSTREAM_FIRST_EVENT_TIMEOUT_MS = 20_000;

/** 空闲上限：任意两次上游数据之间的最长间隔 —— **它才对应「没有响应」**（有流在动就不叫卡） */
export const UPSTREAM_IDLE_TIMEOUT_MS = 10_000;

/**
 * 三档的缺省组合。⚠️ 为什么不是一个总时长：总时长会把「模型正在长思考（每秒都在吐 reasoning）」
 * 与「上游挂住（没有数据到达）」混成一件事 —— 前者掐掉是误杀，后者的特征恰恰是空闲。
 */
export const DEFAULT_WALL_CLOCK_BUDGETS: WallClockBudgets = {
  firstEventMs: UPSTREAM_FIRST_EVENT_TIMEOUT_MS,
  idleMs: UPSTREAM_IDLE_TIMEOUT_MS,
  totalMs: UPSTREAM_REQUEST_MAX_WALL_CLOCK_MS,
};

/** 收尾余量：到点后还要 abort → 结算事务 → 释放持有 → 放闸，给这一段留的时间 */
const TURN_SETTLEMENT_SLACK_MS = 30_000;

/**
 * **一轮还能算活着**的上限 = 单轮墙钟上界 + 收尾余量（180s + 30s = 210s），会话闸 / 额度持有 /
 * 投影的 `interrupted` 判据三处共用；过线即认定写者已死（§11.1 的 Q2、§4.5）。
 */
export const TURN_LIVENESS_TIMEOUT_MS =
  DEFAULT_AGENT_STRUCTURAL_LIMITS.maxWallClockMs + TURN_SETTLEMENT_SLACK_MS;
