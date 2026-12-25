/**
 * 后台「免费额度配置」的**实时预览**派生（🌐 同构：服务端 GET 放一份缺省视角、客户端表单里现算别的假设）。
 * 它只算展示值、不参与任何判定，但每一处折算都**调用判据用的那个函数**（`estimateInputTypicalTokens`），不另写一套算式。
 * ⚠️ `turns/usage.ts` 只依赖同构的 `tokenEstimate`，客户端可安全 import；它哪天引入服务端依赖，这里就得改走接口下发。
 */

import type { ChatMessage } from '@/agent/prompt/prompt';
import { estimateInputTypicalTokens } from '@/agent/turns/usage';
import type { CostModel } from '@/agent/context/tokenEstimate';

/** 预览的假设（**只是展示**：不落库、不进判据）—— 一轮大概带多少历史、问多长、答多长，按汉字算 */
export interface PreviewAssumptions {
  historyChars: number;
  questionChars: number;
  answerChars: number;
}

/** 缺省假设：中文技术问答的典型形态（历史 3 千字 ≈ 十来轮往来、提问 3 百字 ≈ 一段摘录 + 一句话） */
export const DEFAULT_PREVIEW_ASSUMPTIONS: PreviewAssumptions = {
  historyChars: 3_000,
  questionChars: 300,
  answerChars: 1_200,
};

/** 预览要的那几栏（`FreeBudgetConfig` 与线形状都结构化满足它，不必互相 import） */
export interface BudgetPreviewInput {
  chargedTokensPerPeriod: number;
  contextTokensPerSession: number;
  answerMaxOutputTokens: number;
  /** 固定开销（系统提示词 + 工具声明）：由服务端按装配时同一个函数算好传给这里，不猜假设值 */
  fixedOverheadTokens: number;
  costModel: CostModel;
}

/** 派生出来的展示值（界面照它写文案；每一栏都能追到上面某个输入） */
export interface BudgetPreview {
  /** 会话预算 = `contextTokensPerSession`（单会话上下文的上限，也是上下文圆环的分母） */
  sessionBudgetTokens: number;
  /** 输出上限 = `answerMaxOutputTokens`（思考 + 回答共用这一份） */
  outputCapTokens: number;
  /** 输出上限折成汉字（按 `nonAsciiTokensPerChar`，只给个量级） */
  outputCapNonAsciiChars: number;
  /** 会话预算留给**上下文**的额度 = 预算 − 固定开销（系统提示词 + 工具声明）− 输出预留；不够就是 0 */
  contextRoomTokens: number;
  /** 单轮典型实收（按下面的假设那一轮算） */
  typicalTurnBilledTokens: number;
  /** 「每轮都这么花」大约能聊多少轮 = 周期额度 ÷ 单轮典型实收 */
  turnsPerPeriod: number;
  /** 回显假设，界面照它标口径 */
  assumptions: PreviewAssumptions;
}

/**
 * 按当前配置 + 假设派生展示值。固定开销（系统提示词 + 工具声明）由服务端按**装配时同一个函数**算好传进来
 * （`fixedOverhead.ts`），这里不猜假设值 —— 与圆环同一份口径。
 */
export function deriveBudgetPreview(
  input: BudgetPreviewInput,
  assumptions: PreviewAssumptions = DEFAULT_PREVIEW_ASSUMPTIONS,
): BudgetPreview {
  const { costModel } = input;
  const { historyChars, questionChars, answerChars } = assumptions;

  // 假设文本全按**汉字**写：中文问答的典型形态，也让 `nonAsciiTokensPerChar` 直接说了话
  const assumedCjkText = (chars: number) => '好'.repeat(Math.max(0, Math.floor(chars)));
  const assumedMessages: ChatMessage[] = [
    { role: 'user', content: assumedCjkText(historyChars + questionChars) },
    { role: 'assistant', content: assumedCjkText(answerChars) },
  ];

  const typicalTurnBilledTokens =
    input.fixedOverheadTokens + estimateInputTypicalTokens(assumedMessages, costModel);

  return {
    sessionBudgetTokens: input.contextTokensPerSession,
    outputCapTokens: input.answerMaxOutputTokens,
    outputCapNonAsciiChars: Math.floor(input.answerMaxOutputTokens / costModel.nonAsciiTokensPerChar),
    contextRoomTokens: Math.max(
      0,
      input.contextTokensPerSession - input.fixedOverheadTokens - input.answerMaxOutputTokens,
    ),
    typicalTurnBilledTokens,
    turnsPerPeriod:
      typicalTurnBilledTokens > 0 ? Math.floor(input.chargedTokensPerPeriod / typicalTurnBilledTokens) : 0,
    assumptions,
  };
}
