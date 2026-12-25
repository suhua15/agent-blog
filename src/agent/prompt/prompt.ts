/**
 * 进模型上下文的**消息形状与提示词拼装**（🌐 两路公共纯函数）
 *
 * 【为什么值得单独一层】`buildTurnSelectionPayload` / `composeTurnUserMessage` 是**线上那一条 user 消息**的
 * 唯一定义处：写侧与装配侧（`sessionProjection.ts` 的 `toLoopMessages`）必须共用，否则历史回放会拼出与当初
 * 发出时不同的字节。信封那半（标记与令牌）在 `turnContextEnvelope.ts` —— **只在服务端**（§M8 问题 9）。
 */
/**
 * 对话消息（传给模型的 chat completion 格式）
 * - system 角色承载系统提示词（安全纪律 + 回答规范 + 文章上下文）
 * - user / assistant 角色为实际的问答历史
 *
 * 另含**当轮选区块**的载荷构造与拼接（`buildTurnSelectionPayload` / `composeTurnUserMessage` 与两个
 * `TURN_CONTEXT_*` 常量）：事件日志存**载荷原文**，线上那条由装配现封（`turnContextEnvelope.ts`）。
 */
export interface ChatMessage {
  /** 消息角色：system 为系统提示词，user 为用户提问，assistant 为 AI 回答 */
  role: 'system' | 'user' | 'assistant';
  /** 消息正文（纯文本或 Markdown） */
  content: string;
}

/**
 * 用量/延迟元数据 —— 挂在每条 assistant 消息上，供费用明细面板和额度条使用
 * - 同时出现在服务端 TurnUsageFrame 和 browser direct 最终回调里
 * - 所有字段均可选，因为不同 provider 能提供的信息不同
 */
export interface StreamUsageAtom {
  /** 输入 token 数（prompt） */
  inputTokens?: number;
  /** 输出 token 数（completion） */
  outputTokens?: number;
  /** 缓存命中的 token 数（如 prompt cache / prefix cache），不计费或低价计费 */
  cachedTokens?: number;
  /** 参考花费（微元，¥1 = 1,000,000）。若为 0 表示未拿到权威花费，前端会按模型单价字典即时折算 */
  costCnyMicro?: number;
  /** 是否为估算值。true 表示 provider 没返回权威 usage，前端自行估算 */
  estimated?: boolean;
  /** 首 token 延迟（毫秒），从发出请求到收到第一个 delta 的耗时 */
  latencyMs?: number;
  /** 使用的模型名（如 "deepseek-chat"） */
  model?: string;
  /** 传输协议标识（如 "openai/v1/chat.completions · stream"），用于费用明细面板展示和排查 */
  protocol?: string;
}

/**
 * 本轮选区的**载荷**（未封）：只有「选了哪段 + 属于哪一节」
 *
 * 线上那份由装配侧现封（`wrapTurnContextPayload`）；客户端只拿它估字节数，不持有封装规则（§M8 问题 9）。
 */
export function buildTurnSelectionPayload(params: { quote?: string; heading?: string }): string | null {
  const lines: string[] = [];
  if (params.heading) {
    lines.push(`【所处章节】${params.heading}`);
  }
  if (params.quote) {
    lines.push(`【读者选中的原文引用】\n${params.quote}`);
  }
  // ⚠️ 这里**只放「用户选了哪段 + 它属于哪一节」**，不放正文片段（2026-10-11 删掉的那段
  // 【所属章节上下文快照】）：正文由模型自己决定要不要读（`read_current_article_section` 工具），
  // harness 不替它做检索决策，也不为可能用不上的背景每轮付一遍 token。
  if (lines.length === 0) return null;

  return lines.join('\n\n');
}

/**
 * 当轮上下文块的 `plugin` 名
 * 写入方（驱动 / 免费结算）与装配方（`toLoopMessages`）共用这一个字面量，散成两处会静默失配。
 */
export const TURN_CONTEXT_PLUGIN = 'ask-turn-context';

/** 上下文块与提问之间的分隔符（写侧与装配侧共用这一处定义） */
export const TURN_CONTEXT_SEPARATOR = '\n\n';

/**
 * 把「当轮上下文块 + 用户原话」拼成**线上那一条** user 消息（无块时原样返回提问，一个字节不加）
 * 装配端（`sessionProjection.ts` 的 `toLoopMessages`）拼回历史时用的是同一个函数 —— 规则只有一份。
 */
export function composeTurnUserMessage(turnContext: string | null, question: string): string {
  if (!turnContext) return question;
  return `${turnContext}${TURN_CONTEXT_SEPARATOR}${question}`;
}
