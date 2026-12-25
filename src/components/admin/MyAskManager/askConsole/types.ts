import type { AskMessageItem } from '@/components/ask/conversation/types';

/**
 * 控制台消息项 = 前台对话的消息项（`AskMessageItem`）
 *
 * 两者本来就是同一份东西：同一个渲染组件（`AskMessageItemView`）、同一份服务端投影
 * （`@/components/ask/utils/sessionTimeline` 的 `projectionToMessageItems`）。从前这里手抄了
 * 一张字段表，抄漏任何一行就是「控制台静默少一个徽标 / 少一行引用」——
 * 现在直接别名，字段随前台一起演进。
 */
export type ConsoleMessageItem = AskMessageItem;

/** 控制台会话项（含列表项 + 详情态） */
export interface ConsoleSessionItem {
  id: string;
  title: string;
  articleTitle?: string;
  articleSlug?: string;
  heading?: string;
  quote?: string;
  mode: 'free' | 'own' | 'mixed';
  model?: string;
  totalTokens: number;
  updatedAt: string;
  messages: ConsoleMessageItem[];
  /** 是否已从服务端拉取完整消息流水 */
  messagesLoaded?: boolean;
  /**
   * 这条会话的行**服务端还没有**（客户端刚铸的身份，第一轮还没被受理）
   *
   * 侧栏据此把它画成「未发出（可重试）」而不是一条真会话 —— 点进去看到的只能是本地那几条，
   * 删除也只删本地（真发请求会 404）。受理后清掉，由 `markSessionAccepted` 换成真条目。
   */
  isUnsent?: boolean;
}

/** 免费额度状态 */
export interface QuotaData {
  limitTokens: number;
  usedTokens: number;
  remainingTokens: number;
  isExhausted: boolean;
  /** 会话预算（`contextTokensPerSession`）：上下文圆环的分母 —— 不是模型窗口 */
  sessionBudgetTokens: number;
  /** 系统提示词的真值（服务端下发，含「当前文章」标题） */
  systemPromptTokens: number;
  /** 工具声明桶（服务端下发；免费路径今天恒 0） */
  toolTokens: number;
  /** 当轮选区信封的固定开销（服务端用同一个封装函数量好下发） */
  turnEnvelopeTokens: number;
  /** 历史那一段的 token 基线（服务端按模型视图算） */
  conversationBaselineTokens: number;
}

/* `RawSessionMessage`（服务端的「消息行」形状）已删除：详情端点现在下发事件日志的投影，
   映射走 `@/components/ask/utils/sessionTimeline` 的唯一一份 `projectionToMessageItems`。 */
