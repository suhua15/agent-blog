'use client';

import { useMemo } from 'react';
import { estimateContextUsage, type ContextUsage } from '@/agent/context/contextUsage';
import { buildTurnSelectionPayload, composeTurnUserMessage } from '@/agent/prompt/prompt';

interface UseContextUsageParams {
  /** 历史那一段的 token 基线（来自 `/api/ask/quota` 的 `conversationBaselineTokens`，服务端按模型视图算） */
  baselineTokens: number;
  /** 输入框里尚未发出的内容 */
  draft: string;
  /** 本轮选区的引用原文（进**当轮**消息的前缀块，不进 system prompt） */
  turnQuote?: string;
  /** 本轮选区所处的小节标题（同上） */
  turnHeading?: string;
  /** 分母：会话预算（来自 `/api/ask/quota` 的 `sessionBudgetTokens`）—— 不是模型窗口，见 `contextUsage.ts` 文件头 */
  sessionBudgetTokens: number;
  /** 系统提示词真值（来自 `/api/ask/quota` 的 `systemPromptTokens`，服务端按装配时同一个函数算） */
  systemPromptTokens: number;
  /** 工具声明桶（来自 `/api/ask/quota` 的 `toolTokens`；免费路径今天恒 0） */
  toolTokens: number;
  /** 当轮选区信封的固定开销（来自 `/api/ask/quota` 的 `turnEnvelopeTokens`，服务端用同一个封装函数量） */
  turnEnvelopeTokens: number;
}

/**
 * 算出「当前上下文由什么组成、一共多大」，供发送按钮左侧的小圆环展示。
 *
 * 【口径】历史那一段用服务端下发的**模型视图基线**（压缩之后界面仍显示全部轮，只有模型视图会变短）；
 * 客户端只加「输入框里待发的那一条」（见 `contextUsage.ts` 文件头）。
 * 本轮选区块的**载荷**与真实请求同源（同一个 `buildTurnSelectionPayload`）；信封那点开销由服务端量好下发
 * —— 封装规则（标记形状与令牌）只留服务端（§M8 问题 9）。
 *
 * ⚠️ **本函数不参与装配**：它只算数，绝不阻塞提问。
 */
export function useContextUsage({
  baselineTokens,
  draft,
  turnQuote,
  turnHeading,
  sessionBudgetTokens,
  systemPromptTokens,
  toolTokens,
  turnEnvelopeTokens,
}: UseContextUsageParams): ContextUsage {
  return useMemo(() => {
    // 本轮选区块的**载荷**（与真实请求同源）；封装规则只在服务端，这里只拿长度
    const turnSelectionPayload = buildTurnSelectionPayload({ quote: turnQuote, heading: turnHeading });

    // 空输入不算一条消息：拼上选区块后会变成非空串，
    // 若不看 trim 就会把「还没打算发的一条」也算进上下文
    const draftContent = draft.trim() ? composeTurnUserMessage(turnSelectionPayload, draft) : '';

    return estimateContextUsage({
      baselineTokens,
      draft: draftContent,
      // 三个固定数都由服务端下发（提示词与封装规则只在服务端）—— 见 contextUsage.ts 文件头
      systemPromptTokens,
      toolTokens,
      // 只在真要发这一条时才算（没有载荷就没有信封）
      turnEnvelopeTokens: turnSelectionPayload && draft.trim() ? turnEnvelopeTokens : 0,
      sessionBudgetTokens,
    });
  }, [baselineTokens, draft, turnQuote, turnHeading, sessionBudgetTokens, systemPromptTokens, toolTokens, turnEnvelopeTokens]);
}
