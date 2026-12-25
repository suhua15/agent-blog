import { TOOL_ERROR_CODE } from '@/agent/tool/shared/contract';
import type { LoopModelCallResult } from '@/agent/loop/agentLoop';
import type { AgentLoopUsage } from '@/agent/loop/loopGuards';

/**
 * 一次 run（= `runAgentLoop` 的一次调用 = 一轮问答从提问到 `turn/end` 的整段）的**计数器**
 *
 * 【为什么独立成一个模块】这几个量的**更新点**落在两处不同的地方（模型步、工具批次），
 * 而**读点**是第三处（护栏的实时用量、以及最终的 `AgentLoopOutcome` 汇总）。
 * 收进一份闭包之后，「谁在哪一刻加了什么」只有一个答案，循环体只剩编排本身。
 *
 * 纯内存记账：不碰 IO、不碰时钟、不认识驱动。
 *
 * ⚠️ 返回的方法**全部是箭头闭包、不依赖 `this`** —— 所以循环可以把 `accounting.absorbModelCall`
 * 直接当回调传给 `runModelStep`（拆掉引用也不会丢 this）。
 */

/** 汇总后的 outcome 字段（`AgentLoopOutcome` 的组装在 `loopLifecycle`） */
export interface LoopAccountingTotals {
  modelCallCount: number;
  toolCallCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  /** 全部模型调用的缓存命中数合计（与上面两个汇总同源，供计费使用） */
  totalCachedTokens: number;
  /**
   * 本轮是否有任意一次模型调用的 usage 是**估算值**
   *
   * 汇总数只要掺进一次估算就不再权威，界面据此决定要不要标「≈」——
   * 所以判据是「有任意一次」，而不是「最后一次」。
   */
  anyEstimatedUsage: boolean;
  /** 最后一次模型调用的结果（计费与助手消息归档都以它为准）；模型一次都没调成功时为 null */
  finalResult: LoopModelCallResult | null;
}

export interface ToolSettlement {
  status: 'ok' | 'error';
  /** 失败分类码；`section_not_found` 属于正常探索，不计连续失败 */
  errorCode?: string | null;
  /** 失败调用的参数签名；只有同一签名重复失败才累加连击 */
  failureKey?: string | null;
}

export interface LoopAccounting {
  /** 一次模型调用的结果 —— 循环在把它并进上下文的那一刻调（与落库同一个纪律） */
  absorbModelCall(result: LoopModelCallResult): void;
  /**
   * 一次工具执行的结算（`status` 已由 `LoopToolResult.status` 归一化后传入）
   *
   * 连击计数在这里维护：成功清零；`section_not_found` 不计；只有同一参数重复失败才累加。
   */
  noteToolSettled(settlement: ToolSettlement): void;
  /** 交给护栏的实时用量（`usedSteps` 与 `elapsedMs` 由调用方给 —— 它们不是计数器） */
  toUsage(usedSteps: number, elapsedMs: number): AgentLoopUsage;
  /** run 结束时的汇总（`AgentLoopOutcome` 的那几个字段从这里来） */
  toOutcomeTotals(): LoopAccountingTotals;
}

/** 造一份**本轮循环的计数器**（纯内存闭包）：一轮问答只有这一份，四个方法读写同一组 `let` */
export function createLoopAccounting(): LoopAccounting {
  let modelCallCount = 0;
  let toolCallCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let anyEstimatedUsage = false;
  let consecutiveToolFailures = 0;
  let lastFailureKey: string | null = null;
  let finalResult: LoopModelCallResult | null = null;

  /** 记一次模型调用：次数 +1，三代 token 各自累加，非权威 usage 标记下来，并留下这最后一次结果 */
  const absorbModelCall = (result: LoopModelCallResult): void => {
    modelCallCount += 1;
    totalInputTokens += result.inputTokens;
    totalOutputTokens += result.outputTokens;
    totalCachedTokens += result.cachedTokens;
    if (!result.hasAuthoritativeUsage) anyEstimatedUsage = true;
    finalResult = result;
  };

  /** 记一次工具结算：成功清零；section_not_found 不计；同一参数重复失败才累加 */
  const noteToolSettled = ({ status, errorCode, failureKey }: ToolSettlement): void => {
    toolCallCount += 1;
    if (status === 'ok') {
      consecutiveToolFailures = 0;
      lastFailureKey = null;
      return;
    }
    if (errorCode === TOOL_ERROR_CODE.sectionNotFound) return;
    if (failureKey !== null && failureKey !== undefined && failureKey === lastFailureKey) {
      consecutiveToolFailures += 1;
    } else {
      consecutiveToolFailures = 1;
      lastFailureKey = failureKey ?? null;
    }
  };

  /** 导出护栏要的实时用量：步数与墙钟用调用方给的，token 取累计、连击取当前值 */
  const toUsage = (usedSteps: number, elapsedMs: number): AgentLoopUsage => ({
    usedSteps,
    // 预算护栏看的是输入 + 输出累计（缓存命中那部分已经按低价计过费，不在这里重复扣）
    totalTokens: totalInputTokens + totalOutputTokens,
    elapsedMs,
    consecutiveToolFailures,
  });

  /** 导出 run 结束的汇总：模型 / 工具调用数 + 三代 token + 最后那次调用的结果 */
  const toOutcomeTotals = (): LoopAccountingTotals => ({
    modelCallCount,
    toolCallCount,
    totalInputTokens,
    totalOutputTokens,
    totalCachedTokens,
    anyEstimatedUsage,
    finalResult,
  });

  return { absorbModelCall, noteToolSettled, toUsage, toOutcomeTotals };
}
