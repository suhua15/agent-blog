/**
 * 控制台的时间格式与「投影 → 消息项」的出处
 *
 * 【映射只有一份了】消息项不再在这里拼装：`@/components/ask/utils/sessionTimeline` 的
 * `projectionToMessageItems` 是唯一一份（前台对话、历史问答展开、本控制台共用），
 * 这里只保留消费方自己的**时间显示格式**。从前这里的 `mapSessionMessage` 是它的第二份副本 ——
 * 而且那份副本还给 `protocol` 编过一个服务端从未上报的值（服务端恒为 null）。
 */

/** 把时间格式化为人类可读的相对时间（ISO 字符串或毫秒时间戳都行） */
export function formatRelativeTime(time: string | number): string {
  try {
    const date = new Date(time);
    const now = new Date();
    const diffSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

    if (diffSeconds < 60) return '刚刚';
    if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)} 分钟前`;
    if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)} 小时前`;
    if (diffSeconds < 86400 * 3) return `${Math.floor(diffSeconds / 86400)} 天前`;

    return date.toLocaleDateString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '刚刚';
  }
}

