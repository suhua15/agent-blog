import type { TurnOutcome } from '@/agent/events/turnOutcome';
import type { AgentStepEvent } from '@/agent/events/steps';

export type TabKey = 'dashboard' | 'models' | 'sessions' | 'pricing' | 'budget' | 'embedding';

export interface DashboardStats {
  totalSessions: number;
  totalMessages: number;
  totalTokens: number;
  totalCostCnyMicro: number;
  activeUsersCount: number;
  modeDistribution: {
    free: number;
    own: number;
    mixed: number;
  };
}

export interface TrendItem {
  date: string;
  count: number;
  tokens: number;
}

export interface ModelItem {
  id: string;
  displayName: string;
  apiModel: string;
  baseUrl?: string | null;
  provider: string;
  monthlyUsedTokens: number;
  monthlyCapTokens: number;
  usagePercent: number;
  enabled: boolean;
  sort: number;
  apiKeyConfigured: boolean;
  /** Key 的尾部掩码（如 `sk-…c92e`）；未配置时为 null */
  apiKeyMasked: string | null;
  /** **仅表单用**：新填的明文 Key，永不来自服务端；留空表示不修改已存的 Key */
  apiKey?: string;
}

export interface AuditSessionItem {
  id: string;
  title: string;
  user: {
    id: string;
    name: string;
    email: string;
  };
  articleTitle?: string;
  articleSlug?: string;
  heading?: string;
  quote?: string;
  mode: 'free' | 'own' | 'mixed';
  messageCount: number;
  totalTokens: number;
  totalCostMicro: number;
  createdAt: string;
  updatedAt: string;
}

export interface AuditMessageDetail {
  id: string;
  /** user / assistant 为真实问答，system 为系统提示（如免费额度不足），必须与模型回答区分标注 */
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  /** **本轮**选区的引用原文与所处小节（只有 user 行有值）：审计里也要能看出「这一问问的是哪一段」 */
  selectionQuote?: string | null;
  selectionHeading?: string | null;
  model?: string;
  provider?: string;
  protocol?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  costCnyMicro?: number;
  latencyMs?: number;
  /** 本轮怎么结束的（`ok` / `aborted` / `interrupted` / `error`）—— 路由的行形状里同一列叫 `outcome` */
  outcome?: TurnOutcome | null;
  /**
   * 本轮结束原因的错误码（P0-10，如 `length_truncated`）
   *
   * 路由下发的是 `buildSessionMessageRows` 的行形状（字段名沿用旧消息行时代的叫法）——这一列本来就在响应里；
   * 接口不声明、下面不转发，共享组件里的「回答被截断」徽标就会在审计抽屉静默消失。
   */
  errorCode?: string | null;
}

export interface SessionDetailData {
  id: string;
  user: {
    id: string;
    name: string;
    email: string;
  };
  articleTitle?: string;
  articleSlug?: string;
  heading?: string;
  quote?: string;
  mode: string;
  createdAt: string;
  messages: AuditMessageDetail[];
  /** 轨迹步骤（管理员侧由 `/api/admin/ask/sessions/[id]` 一并下发，见那条路由的注释） */
  steps?: AgentStepEvent[];
}
