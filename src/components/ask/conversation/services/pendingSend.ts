/**
 * 待重试的发送动作（localStorage 影子）：一轮**没落库**时写，受理或重试成功后删 ——
 * 刷新后据此还原那条提问 + 红叹号，重试仍用同一个 `clientRequestId`（P0-5 的重投同键）。
 * ⚠️ 只有划词弹窗用它（工作台不跨刷新）；只留**最近一条**。
 */

export interface PendingSend {
  /** 会话身份：首轮失败时是一个**尚未落库**的本地 UUID（重试那一刻由服务端建行） */
  sessionId: string;
  /** 本次发送动作的幂等键 —— 重试必须原样复用 */
  requestId: string;
  text: string;
  quote?: string | null;
  heading?: string | null;
  /** 首轮重试要靠它建行；也靠它认领（换一篇文章再打开弹窗，不该看到上一篇那条没发出去的提问） */
  articleId?: string;
  /** 失败原因：恢复出来仍要内联在那条提问下方 */
  reason: string;
}

const STORAGE_KEY = 'suhua.ask-pending-send';

/** 逐字段校验（坏数据一律当没有，绝不把半截记录还原成气泡） */
function toPendingSend(value: unknown): PendingSend | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const { sessionId, requestId, text, reason } = record;

  if (typeof sessionId !== 'string' || typeof requestId !== 'string') return null;
  if (typeof text !== 'string' || typeof reason !== 'string') return null;

  return {
    sessionId,
    requestId,
    text,
    reason,
    quote: typeof record.quote === 'string' ? record.quote : null,
    heading: typeof record.heading === 'string' ? record.heading : null,
    articleId: typeof record.articleId === 'string' ? record.articleId : undefined,
  };
}

/** 读待重试的动作；`articleId` 与当前上下文不符时**不认领**（那是另一篇文章的提问） */
export function readPendingSend(articleId?: string): PendingSend | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const record = toPendingSend(JSON.parse(raw));
    return record && record.articleId === articleId ? record : null;
  } catch {
    return null;
  }
}

export function writePendingSend(record: PendingSend): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // 隐私模式 / 配额满：影子存不下不影响本轮，失败态照常挂在同屏的气泡上
  }
}

export function clearPendingSend(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 清不掉就留着：它只在下次打开弹窗时被读一次，且仍然是一条「没发出」的提问
  }
}
