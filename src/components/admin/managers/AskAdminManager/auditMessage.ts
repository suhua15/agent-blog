import type { AskMessageItem } from '@/components/ask/conversation/types';
import type { AuditMessageDetail } from './types';

/** 审计行 → 消息项：`role` 在这里做唯一一次收窄，未知角色按系统提示处理。 */
export function toAuditMessageItem(row: AuditMessageDetail): AskMessageItem {
  const base = { id: row.id, content: row.content, createdAt: row.createdAt };
  if (row.role === 'user') {
    return {
      ...base,
      role: 'user',
      selectionQuote: row.selectionQuote ?? null,
      selectionHeading: row.selectionHeading ?? null,
    };
  }
  if (row.role === 'assistant') {
    return {
      ...base,
      role: 'assistant',
      model: row.model,
      outcome: row.outcome ?? undefined,
      errorCode: row.errorCode,
    };
  }
  return { ...base, role: 'system' };
}
