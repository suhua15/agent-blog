/** 日期格式化工具（纯函数，便于单测） */

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** YYYY-MM-DD */
export function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** YYYY-MM-DD HH:mm */
export function formatDateTime(date: Date): string {
  return `${formatDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * YYYY-MM-DD HH:mm:ss
 *
 * 到秒的那一份：审计流水里同一轮的多条消息经常落在同一分钟（提问与回答同一分钟落库），
 * 只到分钟会让两行看起来同一时刻，所以需要的是秒而不是分钟。
 */
export function formatDateTimeSeconds(date: Date): string {
  return `${formatDateTime(date)}:${pad(date.getSeconds())}`;
}
