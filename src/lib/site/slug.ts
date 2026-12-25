/**
 * 草稿占位 slug：只为满足「slug 非空且唯一」这条库约束，**任何时候都不能成为对外 URL**。
 * 判据只此一份 —— 服务端两条写路径与编辑器都调这里，别在调用处各写一遍前缀判断。
 */
export const PLACEHOLDER_SLUG_PREFIX = 'draft-';

/** 造一个草稿占位 slug：毫秒时间戳 + 4 位随机，避开同毫秒并发。 */
export function makePlaceholderSlug(): string {
  return `${PLACEHOLDER_SLUG_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** slug 是否是系统占位（`draft-` 前缀），即「用户还没填真 slug」。 */
export function isPlaceholderSlug(slug: string): boolean {
  return slug.trim().startsWith(PLACEHOLDER_SLUG_PREFIX);
}
