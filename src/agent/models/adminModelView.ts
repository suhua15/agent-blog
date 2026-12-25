import type { AskFreeModel } from '@/generated/prisma/client';
import { maskModelKey, resolveModelApiKey } from './apiKey';

/**
 * 后台条目视图：**白名单**出参。`apiKeyEnc`（密文）与 Key 明文一律不进响应，
 * 只回 `apiKeyConfigured` 与不可逆的尾部掩码 —— 三个管理接口共用它，避免各自手抄字段漏掉一处。
 */
export interface AdminModelView {
  id: string;
  displayName: string;
  provider: string;
  apiModel: string;
  baseUrl: string | null;
  monthlyCapTokens: number;
  monthlyUsedTokens: number;
  usagePercent: number;
  enabled: boolean;
  sort: number;
  apiKeyConfigured: boolean;
  /** Key 的尾部掩码（如 `sk-…c92e`）；未配置时为 null */
  apiKeyMasked: string | null;
}

export function toAdminModelView(model: AskFreeModel): AdminModelView {
  const apiKey = resolveModelApiKey(model);

  return {
    id: model.id,
    displayName: model.displayName,
    provider: model.provider,
    apiModel: model.apiModel,
    baseUrl: model.baseUrl,
    monthlyCapTokens: model.monthlyCapTokens,
    monthlyUsedTokens: model.monthlyUsedTokens,
    usagePercent:
      model.monthlyCapTokens > 0
        ? Math.min(100, Math.round((model.monthlyUsedTokens / model.monthlyCapTokens) * 100))
        : 0,
    enabled: model.enabled,
    sort: model.sort,
    apiKeyConfigured: Boolean(apiKey),
    apiKeyMasked: apiKey ? maskModelKey(apiKey) : null,
  };
}
