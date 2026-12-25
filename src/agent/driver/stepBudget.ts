import type { Prisma } from '@/generated/prisma/client';
import { deductFreeQuota, settleReservationStep, supplementReservation } from '@/agent/quota/quota';
import { addGuestDailyTokens } from '@/agent/quota/guestDailyBudget';
import { recordModelUsage } from '@/agent/models/router';
import { estimateTokensFromText } from '@/agent/context/tokenEstimate';
import { estimateInputTypicalTokens, measureTurnInput } from '@/agent/turns/usage';
import { modelOutputText } from '@/agent/loop/modelOutput';
import { BUDGET_STOP_MESSAGE, TurnBudgetStopError } from '@/agent/driver/turnStops';
import type { LoopMessage, LoopModelCallResult } from '@/agent/loop/agentLoop';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';

/**
 * 一步的**预算与账**：能不能花（每步闸 → `max_tokens`）→ 花了多少（实收）→ 怎么落账（调用方那笔事务）
 *
 * 每次调用前把本轮持有更新为 `max(当前剩余, 目标持有)`；输出顶同时受
 * 台账余量、其他在途持有与会话空间收窄。
 */

/** 一步的账：实收多少、是不是估算的 */
export interface StepBilling {
  billedTokens: number;
  estimated: boolean;
}

/**
 * 每步闸 + 本步的 `max_tokens`（§11.2）
 *
 * 单会话上下文是**每一步都成立**的硬顶：用同一个装配口径现算输入，输出顶随之收窄（连 128 都放不下才停）。
 */
export async function resolveStepOutputBudget(params: {
  userId: string;
  period: string;
  config: FreeBudgetConfig;
  reservationId: string;
  messages: LoopMessage[];
}): Promise<{ ok: true; maxOutputTokens: number } | { ok: false; stop: TurnBudgetStopError }> {
  const inputMeasure = measureTurnInput(params.messages, params.config.costModel);
  const sessionRoomTokens =
    params.config.contextTokensPerSession -
    estimateInputTypicalTokens(params.messages, params.config.costModel);
  const supplemented = await supplementReservation({
    userId: params.userId,
    period: params.period,
    reservationId: params.reservationId,
    inputReservationChars: inputMeasure.reservationChars,
    sessionRoomTokens,
    defaultMaxOutput: params.config.answerMaxOutputTokens,
    config: params.config,
  });
  if (!supplemented.ok) {
    const stop =
      supplemented.reason === 'turn_budget_exhausted'
        ? new TurnBudgetStopError('turn_budget_exhausted', BUDGET_STOP_MESSAGE.turn_budget_exhausted)
        : new TurnBudgetStopError('quota_exhausted', BUDGET_STOP_MESSAGE.quota_exhausted);
    return { ok: false, stop };
  }

  return { ok: true, maxOutputTokens: supplemented.maxOutputTokens };
}

/**
 * 一步的**实收** = `max(0, 输入 − 命中) + 输出`（与收尾结算同一算式）
 *
 * ⚠️ 绝不能拿循环的 raw 累计当基准（它含命中的缓存）：一个 15 万 token 的会话第 2 步就被掐死，
 * 多步会静默退化成单跳（§11.2 把这条写成了硬约束）。
 */
export function billCompletedStep(
  result: LoopModelCallResult,
  fallbackInputTokens: number,
): StepBilling {
  if (result.hasAuthoritativeUsage) {
    return {
      billedTokens: Math.max(0, result.inputTokens - result.cachedTokens) + result.outputTokens,
      estimated: false,
    };
  }

  // 上游一个数字都没给（罕见：`include_usage` 已开）：按典型值兜底 —— 输入用装配态那份，输出按文本折算
  return {
    billedTokens: fallbackInputTokens + estimateTokensFromText(modelOutputText(result.contentBlocks)),
    estimated: true,
  };
}

/**
 * 一步的账落在**调用方那个事务里**（事件行 + 结算一笔提交，§11.3）
 *
 * 三件事同时成立才叫「这一步完整」：扣周期额度、计池子用量、把实收从本轮持有里就地减掉。
 * 返回扣减后的台账读数 —— 每步结算后要顺带下发一帧 `quota`（否则界面额度要等轮结束才动）。
 */
export async function settleStepInTransaction(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    period: string;
    /** 游客日键：非空时同一笔事务里累加全站游客日用量 */
    guestDayKey?: string | null;
    reservationId: string;
    /** 真正服务这一步的那条通道（池子用量按**实际用的那条**记） */
    modelId: string;
    billing: StepBilling;
  },
): Promise<{ isExhausted: boolean; remainingTokens: number } | null> {
  if (params.billing.billedTokens <= 0) return null;

  const updated = await deductFreeQuota(tx, params.userId, params.period, params.billing.billedTokens);
  await recordModelUsage(tx, params.modelId, params.billing.billedTokens);
  await settleReservationStep(tx, params.reservationId, params.billing.billedTokens);
  if (params.guestDayKey) {
    await addGuestDailyTokens(tx, params.guestDayKey, params.billing.billedTokens);
  }

  return { isExhausted: updated.isExhausted, remainingTokens: updated.remainingTokens };
}
