import { NextResponse } from 'next/server';
import { listAvailableFreeModels, getFreeModelChannel } from '@/agent/models/router';
import { prisma } from '@/lib/prisma';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import type { ModelRouteResult } from '@/agent/types';

/**
 * 本轮的**只读判定**：路由可用免费模型 + 单会话上下文装不装得下 —— **一个字都不写**
 *（额度准入与并发闸在开轮事务里，见 `agent/turns/turnOpening.ts`）。
 * 顺序刻意不可调换（先路由、后上下文）：路由必须先于预扣，否则「拿到预算却不发上游」（释放只收敛在收尾）。
 *
 * @param fallbackInputTokens 装配态 prompt 的 token 占用（典型值投影）—— 名字说的是主用途（结算兜底），单会话上下文在这里用它的 prompt 侧
 */
export async function routeTurnModel(params: {
  fallbackInputTokens: number;
  config: FreeBudgetConfig;
  /** 会话钉住的通道 id（null = 没钉过）：仍可用就用它，否则静默回正常路由（§11.5 的「偏好不是硬绑定」） */
  pinnedModelId?: string | null;
}): Promise<ModelRouteResult | Response> {
  const { fallbackInputTokens, config, pinnedModelId } = params;

  // ① 路由可用免费模型（读操作，无副作用；失败不消耗任何额度）：先看会话钉住的那条，其次按剩余容量挑
  const pinned = pinnedModelId ? await getFreeModelChannel(pinnedModelId) : null;
  const routed = pinned ?? (await listAvailableFreeModels(prisma, { limit: 1 }))[0] ?? null;
  if (!routed) {
    // 这一轮**什么都没消耗**（没预扣、没写日志、没调上游）⇒ 客户端可以拿同一个请求键重试
    return NextResponse.json(
      { error: '后台模型维护中，请稍后再试', code: 'models_exhausted', retryable: true },
      { status: 503 },
    );
  }

  // ② 单会话上下文：上下文 + 系统提示词 + 工具声明 + 输出预留 ≤ 会话预算；拒的是「这一轮太高」，
  //   与周期、与额度都无关。输出预留 = 配置项 `answerMaxOutputTokens`（缺省 `ANSWER_MAX_OUTPUT_TOKENS = 8,192`；
  //   不再解析模型能力 —— 池子里的模型窗口动辄 1M，我们真正会拦的一直是它和这 200K）。⚠️ 工具声明那一桶今天恒为 0。
  const outputReserve = config.answerMaxOutputTokens;
  if (fallbackInputTokens + outputReserve > config.contextTokensPerSession) {
    return NextResponse.json(
      {
        error: '本轮上下文已满：先压缩这段对话，或开个新会话再问',
        code: 'context_full',
        retryable: false,
        promptTokens: fallbackInputTokens,
        outputReserve,
        budgetTokens: config.contextTokensPerSession,
      },
      { status: 429 },
    );
  }

  const { model, apiKey, baseUrl } = routed;
  return { model, apiKey, baseUrl };
}
