import { LEAD_SECTION_LABEL } from '@/agent/tool/shared/contract';
import { normalizeHeadingText, normalizeInlineText, SECTION_HEADING_LEVELS } from '@/agent/context/sectionHeading';

/**
 * 文章切分 + 文本开窗（🌐 纯函数）
 *
 * 【现在谁在用】
 * - 服务端工具：`tool/readOtherArticleSection.ts` 按标题取一节正文；`tool/searchArticleSnippets.ts` 用 `clipTextAroundAnchor`
 *   开命中片段；两个读小节工具都靠 `sliceSectionWindow` 按 `offset` 分次返回长小节 —— 都是**模型主动调工具要的字节**。
 * - **选区链路不再用本模块**（2026-10-11）：服务端既不预注入正文摘录，也不再按正文复核章节名
 *   —— 章节名由客户端划词浮钮给（浮钮与 `read_current_article_section` 共用 `sectionHeading.ts` 的口径）。
 *   于是 `Article.content` 除了工具，服务端一次都不读。
 *
 * ⚠️ 纯函数：不得 import `prisma` / `next/server`，也不得碰 DOM。
 */

/** Markdown 侧的一节（与 DOM 侧的 `ArticleSection` 同名不同形：那边挂着标题元素，这边是文本） */
export interface MarkdownSection {
  /** 标题级别 1 | 2 | 3；**文首**为 0 */
  level: number;
  /** 小节名（已归一化）；文首为 `LEAD_SECTION_LABEL` */
  heading: string;
  /** 小节正文，**不含标题行** */
  text: string;
}

/** 由级别派生出切分用的最大级别，保证「哪些级别成节」只有一个来源 */
const MAX_SECTION_HEADING_LEVEL = Math.max(...SECTION_HEADING_LEVELS);

/** 行首 `#`（最多 3 个空格缩进，4 个空格是缩进代码块，不是标题） */
const SECTION_HEADING_PATTERN = new RegExp(`^ {0,3}(#{1,${MAX_SECTION_HEADING_LEVEL}})[ \\t]+(.*)$`);
/** 代码围栏开：``` 或 ~~~（同上，最多 3 个空格缩进） */
const FENCE_OPEN_PATTERN = /^ {0,3}(`{3,}|~{3,})/;
/** 代码围栏闭：只有围栏字符（可有尾随空白） */
const FENCE_CLOSE_PATTERN = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** 窗口两端省略号最多占用的码点数（`…\n` + `\n…`），预留在预算里，保证结果不超 `maxChars` */
const ELLIPSIS_RESERVE_CODE_POINTS = 4;

/**
 * 按 Markdown 源文切分小节（扁平、文档顺序）：h1/h2/h3 任意级别都截断上一节，h4 以下并入当前节；
 * 围栏内的 `#` 不算标题，文首仅非空才成节；正文原样保留、不含标题行。
 * 规则须与 `sectionHeading.ts` 同口径。
 */
export function splitMarkdownSections(content: string): MarkdownSection[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n'); // 统一回车\r与换行符\n为 LF（\n）
  const sections: MarkdownSection[] = [];

  let currentLevel = 0; // 当前节的级别；0 = 文首
  let currentHeading: string = LEAD_SECTION_LABEL;
  let buffer: string[] = []; // 当前节的正文行
  let fence: { char: string; length: number } | null = null; // 当前是否在代码围栏内

  const flush = () => {
    const text = buffer.join('\n').trim();
    buffer = [];
    // 文首为空不成节（引子有内容才算一节）
    if (currentLevel === 0 && !text) return;
    sections.push({ level: currentLevel, heading: currentHeading, text });
  };

  for (const line of lines) {
    if (fence) {
      // 遇到代码围栏关闭字符，退出围栏
      if (isFenceClose(line, fence)) {
        fence = null;
      }
      buffer.push(line);
      continue;
    }

    // 匹配代码围栏的开始字符和长度
    const opened = matchFenceOpen(line);
    if (opened) {
      fence = opened; // 进入代码围栏态
      buffer.push(line);
      continue;
    }

    // 遇到标题行，先把当前buffer结算成一节
    const heading = matchHeading(line);
    if (heading) {
      flush();
      currentLevel = heading.level;
      currentHeading = normalizeHeadingText(heading.text);
      continue;
    }

    buffer.push(line);
  }
  flush();

  return sections;
}

/** 取引文里的第一行非空文本作为锚点（选区可跨行，首行足以定位；整段匹配反而更脆） */
function extractQuoteAnchor(quote: string): string {
  for (const line of quote.split('\n')) {
    const text = line.trim();
    if (text) return text;
  }
  return '';
}

/**
 * 把一段文本裁进 `maxChars`
 *
 * - 装得下 → 原样返回；
 * - 装不下 → **以锚点行（引文或检索词所在的那一行）为中心**向两侧交替扩张，边界对齐到换行；
 * - 连一行都装不下（超长段落、没有换行）→ 只能从行首裁，并注明这一限制。
 *
 * 【为什么导出】站内检索（`tool/searchArticleSnippets.ts`）要给命中开一段片段，
 * 与这里的「按锚点开窗」是同一件事 —— 各写一份的结果会是「两处的省略号位置不一样」这类
 * 没人会去查的偏差。
 */
export function clipTextAroundAnchor(text: string, anchor: string, maxChars: number): string {
  if (codePointLength(text) <= maxChars) return text;
  if (maxChars <= ELLIPSIS_RESERVE_CODE_POINTS) return '…';

  const lines = text.split('\n');
  const anchorIndex = findAnchorLineIndex(lines, anchor);
  const contentBudget = maxChars - ELLIPSIS_RESERVE_CODE_POINTS;

  const window = pickWindowLines(lines, anchorIndex, contentBudget);
  if (window.indexes.length === 0) {
    // 单行就超预算：只能行首裁（按码点居中裁需要「归一化文本 → 源码」的字符级映射，
    // 收益不值这个复杂度，故不做，并把这一限制写在这里而不是假装能居中）
    return `${clipHeadByCodePoint(lines[anchorIndex >= 0 ? anchorIndex : 0] ?? '', contentBudget)}…`;
  }

  const body = window.indexes.map((index) => lines[index]).join('\n');
  return `${window.trimmedHead ? '…\n' : ''}${body}${window.trimmedTail ? '\n…' : ''}`;
}

/** 找到引文所在的行号；原文优先，归一化兜底 */
function findAnchorLineIndex(lines: string[], quote: string): number {
  const anchor = extractQuoteAnchor(quote);
  if (!anchor) return -1;

  const rawIndex = lines.findIndex((line) => line.includes(anchor));
  if (rawIndex >= 0) return rawIndex;

  const normalizedAnchor = normalizeInlineText(anchor);
  if (!normalizedAnchor) return -1;
  return lines.findIndex((line) => normalizeInlineText(line).includes(normalizedAnchor));
}

/**
 * 以锚点行为中心，向两侧**交替**扩张出一段装得进行预算的连续行
 *
 * 交替是为了让窗口尽量围着引文，而不是一头扎到行尾；
 * `idleTurns` 是退出条件 —— 两侧都放不下时必须停，否则「这侧不行就换那侧」会来回空转。
 */
function pickWindowLines(
  lines: string[],
  anchorIndex: number,
  budget: number,
): { indexes: number[]; trimmedHead: boolean; trimmedTail: boolean } {
  const start = anchorIndex >= 0 && anchorIndex < lines.length ? anchorIndex : 0;
  const startLength = codePointLength(lines[start] ?? '');

  // 连**锚点行本身**都装不下（超长段落、整节没有换行）：返回空集，明确告诉调用方
  // 「一行都放不下」。早先这里无条件把锚点行塞进集合，于是这个分支永远走不到 ——
  // 结果是整段超长正文原样返回，`maxChars` 形同不存在。
  if (startLength > budget) {
    return { indexes: [], trimmedHead: false, trimmedTail: false };
  }

  const picked = new Set<number>([start]);

  let used = codePointLength(lines[start] ?? '');
  let up = start - 1;
  let down = start + 1;
  let turnUp = true;
  let idleTurns = 0;

  while (used < budget && idleTurns < 2) {
    const canUp = up >= 0;
    const canDown = down < lines.length;
    if (!canUp && !canDown) break;

    const goingUp = turnUp ? canUp : !canDown;
    const index = goingUp ? up : down;
    const cost = codePointLength(lines[index]) + 1; // +1 是换行符

    if (used + cost <= budget) {
      picked.add(index);
      used += cost;
      if (goingUp) up -= 1;
      else down += 1;
      idleTurns = 0;
    } else {
      idleTurns += 1;
    }
    turnUp = !turnUp;
  }

  const indexes = [...picked].sort((a, b) => a - b);
  return {
    indexes,
    trimmedHead: indexes[0] > 0,
    trimmedTail: indexes[indexes.length - 1] < lines.length - 1,
  };
}

/** 按**码点**裁头部：代理对（emoji / 生僻字）必须算一个字符，否则会劈成半个字符 */
function clipHeadByCodePoint(text: string, maxChars: number): string {
  const codePoints = Array.from(text);
  return codePoints.length <= maxChars ? text : codePoints.slice(0, maxChars).join('');
}

/**
 * 按**码点**计长度
 *
 * 不复用 `steps.ts` 的 `truncateStepField`：那个是「截头 + 补省略号」，本模块要的是
 * 「居中开窗 + 两端省略号」，是另一种操作；共用的只有「按码点计数」这一点技术细节。
 *
 * 【为什么导出】服务端工具（`tool/searchArticleSnippets.ts`、`tool/readOtherArticleSection.ts`）要按同一口径
 * 校验入参与判断「截断了没有」—— 它们各写一份 `Array.from(text).length` 就是三份会漂移的口径。
 */
export function codePointLength(text: string): number {
  return Array.from(text).length;
}

/** 一次「按游标读小节」的窗口：本节总长 + 本次覆盖的码点区间 */
export interface SectionWindow {
  /** 本次返回的正文（区间 `[startOffset, endOffset)` 的原样切片，不加省略号） */
  text: string;
  /** 本节正文的码点总数 */
  totalChars: number;
  /** 本次区间起点；入参越界时夹到 `totalChars` */
  startOffset: number;
  /** 本次区间终点 = 下一次续读该传的 offset */
  endOffset: number;
}

/**
 * 按码点截取小节正文的一段（续读游标）。与 `clipTextAroundAnchor` 分工：
 * 那个是「围绕锚点开窗、两端省略号」（检索片段用），这个是「顺序推进、区间由脚注报给模型」。
 * 越界不抛错，夹到本节末尾 —— 调用方用 `startOffset === totalChars` 判「offset 已超长」。
 */
export function sliceSectionWindow(text: string, offset: number, maxChars: number): SectionWindow {
  const codePoints = Array.from(text);
  const totalChars = codePoints.length;
  const startOffset = Math.min(Math.max(Math.trunc(offset), 0), totalChars);
  const endOffset = Math.min(startOffset + Math.max(maxChars, 0), totalChars);
  return { text: codePoints.slice(startOffset, endOffset).join(''), totalChars, startOffset, endOffset };
}

/** 围栏开：记录字符与长度（闭合必须同字符且不短于开栏） */
function matchFenceOpen(line: string): { char: string; length: number } | null {
  const matched = FENCE_OPEN_PATTERN.exec(line);
  if (!matched) return null;
  const run = matched[1];
  return { char: run[0], length: run.length };
}

function isFenceClose(line: string, fence: { char: string; length: number }): boolean {
  const matched = FENCE_CLOSE_PATTERN.exec(line);
  if (!matched) return false;
  const run = matched[1];
  return run[0] === fence.char && run.length >= fence.length;
}

/**
 * 行首标题匹配
 *
 * 两处按 CommonMark 落实，都不是可选的细节：
 * - `#` 后必须有空白（`#测试` 不是标题，是正文）；
 * - 结尾的 `## x ##` 里那串收尾 `#` 不属于标题文字（渲染后看不到，留着就会与 DOM 侧对不上）。
 */
function matchHeading(line: string): { level: number; text: string } | null {
  const matched = SECTION_HEADING_PATTERN.exec(line);
  if (!matched) return null;

  const text = matched[2].replace(/\s+#+\s*$/, '').trim();
  if (!text) return null;

  return { level: matched[1].length, text };
}
