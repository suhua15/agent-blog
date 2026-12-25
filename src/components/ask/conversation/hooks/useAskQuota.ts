import { useState, useCallback, useEffect } from 'react';
import { FREE_BUDGET_DEFAULTS } from '@/agent/quota/budget';
import type { QuotaState } from '../types';

const INITIAL_QUOTA: QuotaState = {
  limitTokens: 10000,
  usedTokens: 0,
  remainingTokens: 10000,
  isExhausted: false,
  // 首帧先按服务端缺省值给分母（圆环不至于没数），拉取后以接口返回的为准
  sessionBudgetTokens: FREE_BUDGET_DEFAULTS.contextTokensPerSession,
  // 三个固定数只能等服务端算（提示词与封装规则只在服务端）：拉取前按 0 —— 宁可少算，也不猜
  systemPromptTokens: 0,
  toolTokens: 0,
  turnEnvelopeTokens: 0,
  conversationBaselineTokens: 0,
  isGuest: false,
  guestName: null,
};

interface UseAskQuotaReturn {
  quota: QuotaState;
  /**
   * 额度接口回了 401：既没有登录会话、也没有可用的游客身份（取不到 IP 或未配密钥）。
   * 界面据此显示登录引导。
   */
  authRequired: boolean;
  /**
   * 主动刷新额度（发完消息后调用）
   *
   * 传 `sessionId` 覆盖闭包里捕获的 prop：发送收尾那一刻，prop 可能还是「发送前」的空值。
   */
  refreshQuota: (sessionId?: string) => Promise<void>;
  /** 收到 quota 帧时的增量更新 */
  updateFromQuotaFrame: (remaining: number) => void;
  /** 标记额度耗尽 */
  markExhausted: () => void;
}

/**
 * 管理免费额度状态：
 * - 初始化时拉一次 /api/ask/quota（顺带确认身份：登录 / 游客 / 无身份）
 * - 对外暴露 refreshQuota（发完消息后刷新）、updateFromQuotaFrame（流式中增量更新）
 */
export function useAskQuota(sessionId: string | null = null): UseAskQuotaReturn {
  const [quota, setQuota] = useState<QuotaState>(INITIAL_QUOTA);
  const [authRequired, setAuthRequired] = useState(false);

  /**
   * 拉一次额度 + 固定数（两个固定桶 + 当轮信封开销）。带上 `sessionId` 才拿得到**这一会话**的系统提示词真值
   * （提示词里含「当前文章」标题）—— 所以换会话要重取；发送收尾要显式传本次刚铸的 id。
   */
  const refreshQuota = useCallback(async (overrideSessionId?: string) => {
    const targetSessionId = overrideSessionId ?? sessionId;
    const query = targetSessionId ? `?sessionId=${encodeURIComponent(targetSessionId)}` : '';
    try {
      const res = await fetch(`/api/ask/quota${query}`);
      if (res.status === 401) {
        setAuthRequired(true);
        return;
      }
      if (!res.ok) return;
      setAuthRequired(false);
      const data = await res.json();
      setQuota({
        limitTokens: data.limitTokens ?? 10000,
        usedTokens: data.usedTokens ?? 0,
        remainingTokens: data.remainingTokens ?? 10000,
        isExhausted: Boolean(data.isExhausted),
        sessionBudgetTokens: data.sessionBudgetTokens ?? FREE_BUDGET_DEFAULTS.contextTokensPerSession,
        systemPromptTokens: data.systemPromptTokens ?? 0,
        toolTokens: data.toolTokens ?? 0,
        turnEnvelopeTokens: data.turnEnvelopeTokens ?? 0,
        conversationBaselineTokens: data.conversationBaselineTokens ?? 0,
        isGuest: Boolean(data.isGuest),
        guestName: typeof data.guestName === 'string' ? data.guestName : null,
      });
    } catch {
      // 保持本地状态
    }
  }, [sessionId]);

  // 首次加载 + 换会话时重取（会话决定系统提示词真值、配置决定分母）。
  // ⚠️ 在 effect 内定义 async 函数再调用：`set-state-in-effect` 规则判不出异步后续，直接调会被误判。
  useEffect(() => {
    async function loadQuota() {
      await refreshQuota();
    }
    void loadQuota();
  }, [refreshQuota]);

  const updateFromQuotaFrame = useCallback((remaining: number) => {
    setQuota((prev) => ({
      ...prev,
      remainingTokens: remaining,
      usedTokens: Math.max(0, prev.limitTokens - remaining),
      isExhausted: remaining <= 0,
    }));
  }, []);

  const markExhausted = useCallback(() => {
    setQuota((prev) => ({ ...prev, isExhausted: true, remainingTokens: 0 }));
  }, []);

  return { quota, authRequired, refreshQuota, updateFromQuotaFrame, markExhausted };
}
