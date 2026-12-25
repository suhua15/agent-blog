import { NextRequest, NextResponse } from 'next/server';
import { resolveAskIdentity } from '@/lib/guest/identity';
import { readGuestBudgetConfig } from '@/agent/quota/guestBudget';
import { estimateFixedOverheadTokens, estimateTurnEnvelopeTokens } from '@/agent/context/fixedOverhead';
import { AGENT_TOOL_ENTRIES } from '@/agent/tool';
import { estimateConversationBaselineTokens } from '@/agent/session/conversationBaseline';
import { loadSessionEvents } from '@/agent/session/readModels';
import { validateSessionAuth } from '@/agent/session/auth';
import { getUserQuota } from '@/agent/quota/quota';
import { readFreeBudgetConfig } from '@/agent/quota/budgetSettings';
import { toPeriodKey } from '@/agent/quota/periodKey';

/**
 * GET /api/ask/quota
 * 获取当前登录用户在**本周期**的免费问答额度信息 + 圆环要的固定数（两个固定桶 + 当轮信封开销）
 *
 * 【为什么只有 GET】原先的 `PUT`（管理员给自己设额度 / 「不限」哨兵）在 2026-10-12 随周期化删除：
 * 它零调用方、面板从未建，「不限」在周期语义下还会静默失效。要改额度就手改 `AskUserQuota` 行，
 * 或走后台配置入口（`/api/admin/ask-budget`）。
 *
 * `?sessionId=` 可选：带上它才能算出**这一会话**的系统提示词真值（提示词里含「当前文章」标题）。
 */
export async function GET(request: NextRequest) {
  // 只读身份：额度页**不建游客行**（建行只发生在真正发问时，且另有建行闸）
  const actor = await resolveAskIdentity(request);
  if (!actor) {
    return NextResponse.json({ error: '请先登录后再查看问答额度' }, { status: 401 });
  }
  const actorId = actor.id;

  try {
    const baseBudgetConfig = await readFreeBudgetConfig();
    const guestBudget = actor.kind === 'guest' ? await readGuestBudgetConfig() : null;
    const budgetConfig = guestBudget
      ? { ...baseBudgetConfig, chargedTokensPerPeriod: guestBudget.tokensPerPeriod }
      : baseBudgetConfig;
    const period = toPeriodKey(Date.now(), budgetConfig.periodLength);
    // 游客还没落行：给一份无状态的额度视图（首次发问时才建行与额度行）
    const quota = actorId
      ? await getUserQuota(actorId, period, budgetConfig)
      : {
          limitTokens: guestBudget?.tokensPerPeriod ?? budgetConfig.chargedTokensPerPeriod,
          usedTokens: 0,
          remainingTokens: guestBudget?.tokensPerPeriod ?? budgetConfig.chargedTokensPerPeriod,
          reservedTokens: 0,
          availableTokens: guestBudget?.tokensPerPeriod ?? budgetConfig.chargedTokensPerPeriod,
          isExhausted: false,
        };

    // 圆环的固定开销：系统提示词取**真文本**（装配时同一个函数，同一个信封种子）。拿不到会话（不存在 / 无权）
    // 就退回「无标题 + 兜底种子」的基准值 —— 额度本身是这位用户自己的，不该因为一个坏 sessionId 把额度条也打挂。
    // ⚠️ 首轮那条会话行还没建（客户端刚铸 id）⇒ 拿不到真种子，只能用兜底：它只影响圆环上那几个 token 的估计。
    const sessionId = request.nextUrl.searchParams.get('sessionId');
    let articleTitle: string | null = null;
    let articleId: string | null = null;
    let envelopeSeed = actorId ?? `guest:${actor.kind === 'guest' ? actor.ip : ''}`;
    /** 历史那一段的 token 基线：**模型视图**（压缩后界面仍显示全部轮，只有它会变短） */
    let conversationBaselineTokens = 0;
    if (sessionId && actorId) {
      const auth = await validateSessionAuth(actorId, actor.role, sessionId);
      if (!(auth instanceof Response)) {
        articleTitle = auth.session.articleTitle;
        articleId = auth.session.articleId;
        envelopeSeed = auth.session.envelopeSeed;
        try {
          const events = await loadSessionEvents(sessionId);
          // 与装配同一份视图（模型视图 → 典型值）；估算住在 agent/session 里，本端点不碰装配序列
          conversationBaselineTokens = estimateConversationBaselineTokens({
            events,
            envelopeSeed,
            costModel: budgetConfig.costModel,
          });
        } catch (error) {
          // 读不出来不该把额度条一起打挂：退回 0，客户端只会少算历史
          console.warn('[API /api/ask/quota] 计算会话基线失败，按 0 处理', { sessionId, error });
        }
      }
    }
    // 固定额度开销：系统提示词 + 工具声明（后者是请求体 `tools` 的字节量，装配时确实下发）
    const fixedOverheadTokens = estimateFixedOverheadTokens({
      articleTitle,
      articleId,
      delimiterSeed: envelopeSeed,
      toolEntries: AGENT_TOOL_ENTRIES,
    });
    // 当轮选区的信封开销：口径算进「对话消息」，但要由服务端量（封装函数只在服务端）
    const turnEnvelopeTokens = estimateTurnEnvelopeTokens(envelopeSeed);

    return NextResponse.json({
      period,
      isGuest: actor.kind === 'guest',
      guestName: actor.kind === 'guest' ? actor.name : null,
      limitTokens: quota.limitTokens,
      usedTokens: quota.usedTokens,
      remainingTokens: quota.remainingTokens,
      // 在途持有与真实可用额度（两者用于排查「并发被挡」「崩溃后额度没还回来」）
      reservedTokens: quota.reservedTokens,
      availableTokens: quota.availableTokens,
      isExhausted: quota.isExhausted,
      // 单会话上下文的上限：客户端圆环拿它当分母 —— 分母是**我们自己的预算**，不是模型窗口
      sessionBudgetTokens: budgetConfig.contextTokensPerSession,
      // 固定开销两桶（系统提示词真值 / 工具声明）：圆环不再拿假设值猜（P0-18）
      ...fixedOverheadTokens,
      // 当轮选区信封的开销（§M8 问题 9）：没有载荷时客户端不叠加它
      turnEnvelopeTokens,
      // 历史那一段的基线（模型视图）：圆环在它上面只加「输入框里待发的那一条」
      conversationBaselineTokens,
    });
  } catch (error) {
    console.error('[API /api/ask/quota] 获取额度失败:', error);
    return NextResponse.json({ error: '获取额度信息失败，请稍后重试' }, { status: 500 });
  }
}
