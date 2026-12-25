/**
 * Agent 工具的站点资源计数（按「用户 × 工具 × 自然日」）
 *
 * 【它是干什么的】
 * 三件工具都在服务端执行，每跑一次就吃一次站点的资源（CPU + 读库）。这与模型花掉多少 token
 * 毫无关系 —— 所以必须有独立于 token 额度的频控：否则任何人都能把我们的库当成免费检索 API 刷。
 *
 * 【与免费额度的关系】互不相干，刻意不复用：
 * `AskUserQuota` 计的是「终身 token」（单位 token、不重置），这里计的是「按日调用次数」
 * （单位次、每天重置）。单位与重置语义都不同，共用一张表迟早两头都不准。
 *
 * 【⚠️ 本模块 import `prisma` 的类型，**不得**被客户端组件 import】
 * 客户端侧只许 import 零依赖的 `./contract.ts`（工具名与错误码都从那里取）。
 */

import type { PrismaClient } from '@/generated/prisma/client';

/**
 * 只声明本模块用到的那两项能力（探针可注入替代品）
 *
 * 两张表缺一不可：`askToolUsage` 是**计数器**（一行 = 某人某天用了某工具多少次），
 * `askToolCall` 是**幂等键登记簿**（一行 = 一次调用）。判重靠后者的唯一约束，
 * 而不是先查计数器再决定 —— 见 `consumeToolUsage`。
 */
export type ToolUsageStore = Pick<PrismaClient, 'askToolUsage' | 'askToolCall'>;

/**
 * 计数所属的自然日（**东八区**）
 *
 * 为什么不用 UTC：站点与用户都在国内，「今天」指的是用户理解的今天 ——
 * 这是产品口径，不是技术细节，所以写成一个命名函数而不是散在各处的 `toISOString().slice()`。
 *
 * @param now 毫秒时间戳（注入形态，便于断言日界）
 */
export function getToolUsageDay(now: number = Date.now()): string {
  const chinaOffsetMs = 8 * 60 * 60 * 1000;
  return new Date(now + chinaOffsetMs).toISOString().slice(0, 10);
}

/** 一次计数的结论 */
export interface ToolUsageDecision {
  /** 本次调用是否放行 */
  allowed: boolean;
  /** 本次调用**之后**的当日累计次数 —— 权威值来自数据库返回值，不是本地估算 */
  count: number;
  /** 当日上限（回话时用得上） */
  limit: number;
  /**
   * 本次调用是否命中了幂等键（即：这是同一次调用的重投，**没有**重复计数）
   *
   * 它只是事实陈述，供断言与排查用。调用方**仍然执行**工具 —— 重投要的正是上一次没拿到的结果。
   */
  deduplicated: boolean;
}

/**
 * 记一次工具调用并给出是否放行：先认领幂等键（重投只读现有计数、不再递增），
 * 认领成功或未传键时把当日计数加一（原子 `upsert`），再按 `count <= limit` 判定是否放行。
 */
export async function consumeToolUsage(
  params: {
    userId: string;
    toolName: string;
    limit: number;
    day?: string;
    /**
     * 调用方生成的幂等键；不传即退化成「每次都算一次」（与加重试之前的行为完全一致）
     *
     * 它由**每一次工具调用**生成，同一次调用的重投必须复用同一个值 ——
     * 那些值由调用方（循环驱动）生成。
     */
    idempotencyKey?: string | null;
  },
  deps: { store: ToolUsageStore },
): Promise<ToolUsageDecision> {
  const day = params.day ?? getToolUsageDay();
  const identity = { userId: params.userId, toolName: params.toolName, day };
  const idempotencyKey = params.idempotencyKey?.trim() || null;

  if (idempotencyKey) {
    const claimed = await claimToolCall(identity, idempotencyKey, deps.store);
    if (!claimed) {
      // 重投不递增：上次的递增已在这个计数里，用它判定与首次结论一致（首次被拒则这次照样拒）
      const counter = await deps.store.askToolUsage.findUnique({
        where: { userId_toolName_day: identity },
        select: { count: true },
      });
      const count = counter?.count ?? 0;
      return { allowed: count <= params.limit, count, limit: params.limit, deduplicated: true };
    }
  }

  const row = await deps.store.askToolUsage.upsert({
    where: { userId_toolName_day: identity },
    create: { ...identity, count: 1 },
    update: { count: { increment: 1 } },
    select: { count: true },
  });

  return {
    allowed: row.count <= params.limit,
    count: row.count,
    limit: params.limit,
    deduplicated: false,
  };
}

/**
 * 认领一个幂等键：插入成功 = 这次调用第一次到来
 *
 * 撞 `@@unique` 说明**这一枪已经打过**（P2002），返回 false 而不是抛错；
 * 其它错误照常抛出 —— 把数据库故障当成「已计过数」会静默放行，那就等于没有限流。
 */
async function claimToolCall(
  identity: { userId: string; toolName: string; day: string },
  idempotencyKey: string,
  store: ToolUsageStore,
): Promise<boolean> {
  try {
    await store.askToolCall.create({ data: { ...identity, idempotencyKey } });
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') return false;
    throw error;
  }
}
