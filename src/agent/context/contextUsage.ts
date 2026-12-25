/**
 * 上下文用量估算（同构：纯计算，不碰 DOM、不碰 prisma）
 *
 * 【为什么只能是估算】
 * 上游只在每次模型调用结束时回「这次消耗了多少 input / output token」，
 * **从不回**「当前上下文由什么组成、一共多大」；而界面上要展示的正是后者。
 * 所以这里用项目自己的成本模型（`tokenEstimate.ts` 的 `estimateTokensFromText`）逐块折算。
 *
 * ⚠️ **两个固定桶都由服务端下发**（P0-18，2026-10-14 起）：真提示词只在服务端，客户端不再持有它 ——
 * 服务端用**装配时同一个函数**算好（`fixedOverhead.ts`）随额度接口下发，圆环因此与真实请求同源。
 * 从前这一桶是客户端的假设值（`COST_MODEL.assumedSystemPromptTokens`，已删）；**2026-10-15** 起当轮信封的开销（`turnEnvelopeTokens`）也由服务端量好下发。
 *
 * ⚠️ **界面必须标「≈」**：对话那桶与协议开销仍是估算，别让用户当成账单数字。
 *
 * 【口径：三个桶 + 一个分母】
 *   系统提示词 = 服务端下发的真值（身份 + 纪律 + 当前文章标题，全是**会话级常量**；选区随轮变化，进当轮 user 消息）
 *   工具定义   = 服务端下发的工具桶（免费路径今天恒 0 —— 请求不带 `tools`；接上工具后含可用性段落与声明体积）
 *   对话消息   = 服务端基线（模型视图的历史）+ 输入框里待发的那一条
 *                待发那条含**本轮选区块**（引用原文 + 所处章节），与真实请求同源
 *   分母       = **会话预算**（`contextTokensPerSession`，缺省 200K）—— 不是模型窗口：池子里的模型动辄 1M，
 *                拿它当分母占比永远很小、用户看不见「快满了」；而我们真正会拦的一直是这个 200K（单会话上下文）
 *
 * 【已知偏差，别当 bug】
 * 1. 历史那一段改由**服务端基线**（`conversationBaselineTokens`）给出：它与真实请求同一份模型视图
 *    （压缩之后界面仍显示全部轮，只有模型视图会变短）。客户端只在它上面加「输入框里待发的那一条」。
 * 2. 不含各厂商 chat 模板的真实开销（角色标记、分隔符），这里按
 *    `COST_MODEL.perMessageOverheadTokens` 补一个固定值，仍是估算。
 *
 * 【为什么在 `common/`】它是纯计算，两条界面（划词弹窗 / 管理台控制台）共用同一份口径；它只依赖
 * `tokenEstimate`（成本模型）。别让它反向依赖某一条钱路或用例 —— 那会把口径拆成两份。
 */

import { COST_MODEL, estimateTokensFromText } from '@/agent/context/tokenEstimate';

export interface ContextUsageInput {
  /**
   * 历史那一段的 token 基线：**服务端按模型视图算好的真值**（`projectSession(...).messages`）
   *
   * 客户端不再自己累加界面消息 —— 那条路在压缩之后必然撒谎（界面显示全部轮，模型只看到纪要）。
   */
  baselineTokens: number;
  /**
   * 待发的**当轮完整消息文本**（还没发出去的那一条）
   *
   * 由调用方按自己的路径拼好（`useContextUsage`）：
   * - 免费路径 = 本轮选区块 + 提问（`composeTurnUserMessage`）
   * 拼装**必须与真实请求同源**：这里少算一截，圆环就系统性偏小（而"少算"比"多算"更难发现）。
   */
  draft: string;
  /**
   * 系统提示词那一桶的 token 数（**服务端下发的真值**）
   *
   * 客户端不持有提示词（那正是要堵的洞），所以由服务端用**装配时同一个函数**算好（`fixedOverhead.ts`）
   * 随额度接口下发 —— 从前这里传的是假设值，圆环因此与真实请求不同源（P0-18 已修）。
   */
  systemPromptTokens: number;
  /** 工具声明桶的 token 数（同样由服务端下发；免费路径今天恒 0，接上工具后自动有值） */
  toolTokens: number;
  /** 当轮选区信封的固定开销（服务端用同一个封装函数量好下发；本轮没有选区时传 0） */
  turnEnvelopeTokens: number;
  /** 分母：**会话预算**（`contextTokensPerSession`，服务端配置，缺省 200K）—— 由调用方从配置取 */
  sessionBudgetTokens: number;
}

export interface ContextUsage {
  systemPromptTokens: number;
  toolTokens: number;
  messageTokens: number;
  /** 三个桶之和 */
  totalTokens: number;
  /** 分母（会话预算），原样带出供界面展示「已用 / 预算」 */
  sessionBudgetTokens: number;
  /** 已用比例 0~1（夹紧到 1：超预算时环画满，不再溢出） */
  usedRatio: number;
}

/**
 * 估算当前上下文用量
 *
 * 纯函数：同样的入参必然得到同样的结果（界面可以在每次输入/流式增量后直接重算）。
 */
export function estimateContextUsage(input: ContextUsageInput): ContextUsage {
  const { perMessageOverheadTokens } = COST_MODEL;

  // --- 系统提示词：服务端下发的真值（含「当前文章」标题），只在这里补一条消息的协议开销 ---
  const systemPromptTokens = input.systemPromptTokens + perMessageOverheadTokens;

  // --- 工具定义：也由服务端下发（含可用性段落与原生 tools 声明的体积），客户端不另算一份 ---
  const toolTokens = input.toolTokens;

  // --- 对话消息：服务端基线（已含每条消息的协议开销）+ 输入框里待发的那一条 ---
  let messageTokens = input.baselineTokens;
  if (input.draft.trim()) {
    // 信封（不可信围栏的抬头 / 纪律 / 定界符）也算这一条消息的体积
    messageTokens += estimateTokensFromText(input.draft) + perMessageOverheadTokens + input.turnEnvelopeTokens;
  }

  const totalTokens = systemPromptTokens + toolTokens + messageTokens;

  // 分母固定是**会话预算**（不再是模型窗口）：夹紧到 1，超预算时环比画满而不是溢出
  const sessionBudgetTokens = Math.max(1, input.sessionBudgetTokens);
  const usedRatio = Math.min(1, totalTokens / sessionBudgetTokens);
  return { systemPromptTokens, toolTokens, messageTokens, totalTokens, sessionBudgetTokens, usedRatio };
}
