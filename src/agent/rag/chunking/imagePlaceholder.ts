const INLINE_IMAGE_PATTERN = /!\[([^\]]*)\]\([^)]*\)/g;
const REFERENCE_IMAGE_PATTERN = /!\[([^\]]*)\]\[[^\]]*\]/g;
const HTML_IMAGE_PATTERN = /<img\b[^>]*>/gi;
const HTML_ALT_PATTERN = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

function buildPlaceholder(alt: string): string {
  const trimmed = alt.trim();
  return trimmed === '' ? '[图片]' : `[图片：${trimmed}]`;
}

function extractHtmlAlt(match: string): string {
  const matched = HTML_ALT_PATTERN.exec(match);
  return matched?.[1] ?? matched?.[2] ?? '';
}

/**
 * 把图片语法换成占位符：URL 不进块文本与索引，alt 保留。
 * 只处理正文与表格；代码块里的图片语法是示例，原样保留。
 */
export function replaceImagesWithPlaceholder(text: string): string {
  return text
    .replace(INLINE_IMAGE_PATTERN, (_match: string, alt: string) => buildPlaceholder(alt))
    .replace(REFERENCE_IMAGE_PATTERN, (_match: string, alt: string) => buildPlaceholder(alt))
    .replace(HTML_IMAGE_PATTERN, (match: string) => buildPlaceholder(extractHtmlAlt(match)));
}
