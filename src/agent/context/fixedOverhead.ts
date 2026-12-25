import { buildAskSystemPrompt } from '@/agent/prompt/systemPrompt';
import { wrapTurnContextPayload } from '@/agent/prompt/turnContextEnvelope';
import { COST_MODEL, estimateTokensFromText, type CostModel } from '@/agent/context/tokenEstimate';
import type { AgentToolEntry } from '@/agent/tool';

/** 量信封开销用的占位载荷：它自占一整行，量完把那一行摘掉，剩下的就是信封自身 */
const ENVELOPE_PROBE_PAYLOAD = 'x';

/** 固定开销的**两个桶**（§1.1 口径：不随对话增长，所以圆环可以把「已用」拆成它们 + 对话消息） */
export interface FixedOverheadTokens {
  /** 系统提示词的**真文本**折算值（含「当前文章」标题 —— 它是会话级常量） */
  systemPromptTokens: number;
  /** 工具声明桶：请求体 `tools` 字段的字节量（按条目声明折算；没传条目才是 0） */
  toolTokens: number;
}

/**
 * 算**真实**固定开销：直接取装配时那份 system prompt（与 `buildChatMessages` 同一个函数、
 * 同一个种子），客户端不再拿假设值猜 —— 这是 P0-18 的「同源」要求（`01` §1.7）。
 * ⚠️ 两个桶必须一起有值：传了工具条目，提示词里的可用性段与请求体的 `tools` 都要算进去。
 */
export function estimateFixedOverheadTokens(
  params: {
    articleTitle?: string | null;
    articleId?: string | null;
    delimiterSeed: string;
    /** 本轮下发的工具条目；不传 = 请求不带 `tools`、提示词也没有工具可用性段 */
    toolEntries?: readonly AgentToolEntry[];
  },
  costModel: CostModel = COST_MODEL,
): FixedOverheadTokens {
  const toolEntries = params.toolEntries ?? [];
  const systemPrompt = buildAskSystemPrompt({
    articleTitle: params.articleTitle ?? undefined,
    articleId: params.articleId ?? undefined,
    delimiterSeed: params.delimiterSeed,
    toolEntries,
  });

  return {
    systemPromptTokens: estimateTokensFromText(systemPrompt, costModel),
    toolTokens:
      toolEntries.length > 0
        ? estimateTokensFromText(
            JSON.stringify(toolEntries.map((entry) => entry.declaration)),
            costModel,
          )
        : 0,
  };
}

/**
 * 当轮选区信封（抬头 + 纪律句 + 两行标记）的 token 开销
 *
 * ⚠️ 它**不属于**上面那两个桶：口径上算进「对话消息」那一项（§1.1 的四项）。挂在本模块只因封装函数
 * 只在服务端 —— 客户端要量它，只能由这里量好随额度接口下发（§M8 问题 9）。
 */
export function estimateTurnEnvelopeTokens(delimiterSeed: string, costModel: CostModel = COST_MODEL): number {
  // 现封一次带占位载荷的块，摘掉载荷那一行 ⇒ 剩下的才是信封自身
  const envelope = wrapTurnContextPayload(ENVELOPE_PROBE_PAYLOAD, delimiterSeed);
  return estimateTokensFromText(envelope.replace(`\n${ENVELOPE_PROBE_PAYLOAD}\n`, '\n'), costModel);
}
