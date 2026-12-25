/**
 * Agent 统一用量与 Token 累加器
 * 负责单轮（Turn）中多次模型调用（ModelCall）的用量聚合与度量。
 */

import { COST_MODEL, measureTextCharacters, tokensFromCharacterMeasure, type CostModel } from '@/agent/context/tokenEstimate';

/**
 * 单次模型调用的用量快照
 *
 * 一个 Turn 可能包含多次模型调用（如 Agent 循环里每次 tool result 后再次请求模型），
 * 每次调用的用量独立记录在 calls[] 中，便于将来按步落 `step/*` 事件做步级审计。
 */
export interface ModelCallUsage {
  /** 该调用在 Agent 循环中的 step 序号（从 0 开始） */
  stepIndex: number;
  /** 本次调用的上游模型标识（如 "deepseek-chat"） */
  model: string;
  /** 本次调用的输入 token 数 */
  inputTokens: number;
  /** 本次调用的输出 token 数 */
  outputTokens: number;
  /** 本次调用命中上游缓存的 token 数 */
  cachedTokens: number;
  /** 本次调用的思考 token 数（只作观测，账仍按 `outputTokens` 记；不报该字段的上游恒为 0） */
  reasoningTokens: number;
  /** 用量是否来自上游权威 usage 字段（true = 直接取 provider 返回；false = 本地估算） */
  authoritative: boolean;
  /** 本次调用的首 token 延迟（毫秒） */
  latencyMs: number;
}

/**
 * 单轮（Turn）的聚合用量
 *
 * 由 createTurnUsage() 创建空白累加器，Agent 循环中每完成一次模型调用就 addModelCall() 一次。
 * 聚合字段（inputTokens/outputTokens/totalTokens/cachedTokens）是 calls[] 的求和结果。
 * 被驱动的结算读取（每步的实收 + 轮末的 usage atom）。
 */
export interface TurnUsage {
  /** 每步调用明细（将来落 `step/*` 事件的数据源） */
  calls: ModelCallUsage[];
  /** 合计输入 token 数（所有 calls.inputTokens 求和） */
  inputTokens: number;
  /** 合计输出 token 数（所有 calls.outputTokens 求和） */
  outputTokens: number;
  /** 合计缓存 token 数（所有 calls.cachedTokens 求和） */
  cachedTokens: number;
  /** 合计思考 token 数（所有 calls.reasoningTokens 求和）—— 只作观测与审计，不参与算式 */
  reasoningTokens: number;
  /** 合计总量（inputTokens + outputTokens） */
  totalTokens: number;
  /** 是否至少有一次调用的用量来自上游权威 usage。初始为 true，遇到非权威调用会降为 false */
  hasAuthoritative: boolean;
}

/**
 * 创建空白的 TurnUsage 累加器
 */
export function createTurnUsage(): TurnUsage {
  return {
    calls: [],
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    hasAuthoritative: true, // 初始为 true，如果遇到非权威的调用则会标记
  };
}

/**
 * 累加单次模型调用的用量
 */
export function addModelCall(turn: TurnUsage, call: ModelCallUsage): void {
  turn.calls.push(call);
  turn.inputTokens += call.inputTokens;
  turn.outputTokens += call.outputTokens;
  turn.cachedTokens += call.cachedTokens;
  turn.reasoningTokens += call.reasoningTokens;
  turn.totalTokens += call.inputTokens + call.outputTokens;
  if (!call.authoritative) {
    turn.hasAuthoritative = false;
  }
}

/**
 * 每条消息在**字符口径**里留的余量（role / 分隔符等）。
 * 与 `costModel.perMessageOverheadTokens` 不是同一个量：这个按字符计，那个按 token 计。
 */
const PER_MESSAGE_CHAR_OVERHEAD = 8;

/** 装配后输入的一次测量结果：两种口径，用途不同，别互相替代 */
export interface TurnInputMeasure {
  /** 典型值（token）：单会话上下文、压缩水位、结算兜底、圆环 */
  typicalTokens: number;
  /** 预扣上界（字符数代理）：周期额度在途持有；不是 token 数 */
  reservationChars: number;
}

/**
 * 一次遍历装配消息，同时给出典型 token 与预扣字符上界。
 * 前者用于空间/展示，后者用于额度持有；两者不能互相替代。
 */
export function measureTurnInput(
  messages: readonly { content: string }[],
  costModel: CostModel = COST_MODEL,
): TurnInputMeasure {
  let typicalTokens = 0;
  let reservationChars = 0;
  for (const message of messages) {
    const characters = measureTextCharacters(message.content);
    typicalTokens += tokensFromCharacterMeasure(characters, costModel) + costModel.perMessageOverheadTokens;
    reservationChars += characters.utf16Units + PER_MESSAGE_CHAR_OVERHEAD;
  }
  return { typicalTokens, reservationChars };
}

/**
 * 输入 token 的典型值（空间判定 / 结算兜底 / 圆环共用）。
 * 与 `measureTurnInput(...).reservationChars` 是两种口径，别混。
 */
export function estimateInputTypicalTokens(
  messages: readonly { content: string }[],
  costModel: CostModel = COST_MODEL,
): number {
  return measureTurnInput(messages, costModel).typicalTokens;
}
