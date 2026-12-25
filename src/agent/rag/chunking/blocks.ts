import { replaceImagesWithPlaceholder } from '@/agent/rag/chunking/imagePlaceholder';

export type MarkdownBlockKind = 'prose' | 'code' | 'table';

export interface MarkdownBlock {
  kind: MarkdownBlockKind;
  text: string;
}

// 最多 3 个空格缩进；4 个空格是缩进代码块，不算围栏
const FENCE_OPEN_PATTERN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE_PATTERN = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
// 连续 `|` 开头的行归一个表格块
const TABLE_ROW_PATTERN = /^ {0,3}\|/;

/** 先找空行，再找换行，最后找句末标点；都没有才硬切 */
const BOUNDARY_LIST = ['\n\n', '\n', '。', '！', '？', '；', '…', '.', '!', '?', ';'] as const;

interface Fence {
  char: string;
  length: number;
}

function matchFenceOpen(line: string): Fence | null {
  const matched = FENCE_OPEN_PATTERN.exec(line);
  if (matched === null) return null;
  return { char: matched[1][0], length: matched[1].length };
}

/** 闭合围栏必须同字符、且长度不短于开栏（``` 不能被 ` 关闭） */
function isFenceClose(line: string, fence: Fence): boolean {
  const matched = FENCE_CLOSE_PATTERN.exec(line);
  if (matched === null) return false;
  return matched[1][0] === fence.char && matched[1].length >= fence.length;
}

/**
 * 把小节正文拆成三类块：段落、围栏代码块、连续表格行。
 * 围栏内的 `#` / `|` / 空行都留在 code 块；图片只替换段落与表格。
 */
export function splitBlocks(text: string): MarkdownBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];

  let fence: Fence | null = null; // 只做状态标记，围栏内不解析标题
  // 三类内容各自缓冲；同一时刻只有一个非空
  let fenceLines: string[] = [];
  let paragraphLines: string[] = [];
  let tableLines: string[] = [];

  // 段落 / 表格把图片语法换成占位文本；代码块原样保留
  const flushParagraph = () => {
    const merged = replaceImagesWithPlaceholder(paragraphLines.join('\n')).trim();
    paragraphLines = [];
    if (merged !== '') blocks.push({ kind: 'prose', text: merged });
  };

  const flushTable = () => {
    const merged = replaceImagesWithPlaceholder(tableLines.join('\n')).trim();
    tableLines = [];
    if (merged !== '') blocks.push({ kind: 'table', text: merged });
  };

  const flushFence = () => {
    const merged = fenceLines.join('\n').trim();
    fenceLines = [];
    if (merged !== '') blocks.push({ kind: 'code', text: merged });
  };

  for (const line of lines) {
    // 围栏优先：里面的 `#`、`|`、空行都不能触发下面的分支
    if (fence !== null) {
      fenceLines.push(line);
      if (isFenceClose(line, fence)) {
        fence = null;
        flushFence();
      }
      continue;
    }

    const opened = matchFenceOpen(line);
    if (opened !== null) {
      // 开栏前先结算段落 / 表格，避免上一块被吞进代码
      flushParagraph();
      flushTable();
      fence = opened;
      fenceLines = [line]; // 开栏行本身也属于代码块
      continue;
    }

    if (TABLE_ROW_PATTERN.test(line)) {
      // 连续的 `|` 行归一个表格；空行或普通行会把它 flush
      flushParagraph();
      tableLines.push(line);
      continue;
    }

    if (line.trim() === '') {
      // 空行只做分隔，本身不进任何块
      flushParagraph();
      flushTable();
      continue;
    }

    // 普通行先结算表格，再累积成段落
    flushTable();
    paragraphLines.push(line);
  }

  // 未闭合的围栏也作为 code 输出，避免格式写坏时丢内容
  if (fence !== null) flushFence();
  flushParagraph();
  flushTable();

  return blocks;
}

/** 在 `offset + maxChars` 内从后往前找边界，返回相对 offset 的切点；没有则 -1 */
function findBoundary(codePoints: readonly string[], offset: number, maxChars: number): number {
  const limit = Math.min(offset + maxChars, codePoints.length);

  for (const boundary of BOUNDARY_LIST) {
    const boundaryChars = Array.from(boundary);
    const start = limit - boundaryChars.length;
    for (let index = start; index > offset; index -= 1) {
      let matched = true;
      for (let cursor = 0; cursor < boundaryChars.length; cursor += 1) {
        if (codePoints[index + cursor] !== boundaryChars[cursor]) {
          matched = false;
          break;
        }
      }
      if (matched) return index + boundaryChars.length - offset;
    }
  }

  return -1;
}

/** 超长块按「空行 → 换行 → 句末标点 → 硬切」切成不超过 `maxChars` 的片段 */
export function splitLongBlock(text: string, maxChars: number): string[] {
  const codePoints = Array.from(text);
  if (codePoints.length <= maxChars) return [text];

  const pieces: string[] = [];
  let offset = 0;

  while (offset < codePoints.length) {
    const remaining = codePoints.length - offset;
    if (remaining <= maxChars) {
      pieces.push(codePoints.slice(offset).join(''));
      break;
    }

    const boundary = findBoundary(codePoints, offset, maxChars);
    const size = boundary > 0 ? boundary : maxChars;
    pieces.push(codePoints.slice(offset, offset + size).join(''));
    offset += size;
  }

  return pieces.filter((piece) => piece.trim() !== '');
}
