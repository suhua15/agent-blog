import { codePointLength, splitMarkdownSections } from '@/agent/context/sectionExcerpt';
import { buildHeadingPaths } from '@/agent/rag/chunking/breadcrumb';
import { splitBlocks, splitLongBlock } from '@/agent/rag/chunking/blocks';
import type { ChunkDraft } from '@/agent/rag/shared/types';

/** 普通段落累积目标；不是模型上限，是检索粒度 */
export const CHUNK_MAX_CHARS = 1200;
/** 代码块 / 表格的原子上限；超过才按空行、换行切 */
export const ATOMIC_BLOCK_MAX_CHARS = 6000;
/** 小于它的块并入相邻块，避免 72 字符的碎片 */
export const CHUNK_MIN_CHARS = 200;
/** 合并后的硬上界：6,000 原子块 + 相邻碎片 */
export const CHUNK_HARD_MAX_CHARS = 6500;

function mergeSmallChunks(chunks: readonly string[]): string[] {
  const merged = [...chunks];
  let index = 0;

  while (index < merged.length) {
    if (codePointLength(merged[index]) >= CHUNK_MIN_CHARS) {
      index += 1;
      continue;
    }

    const next = index + 1 < merged.length ? merged[index + 1] : null;
    if (next !== null && codePointLength(merged[index]) + 2 + codePointLength(next) <= CHUNK_HARD_MAX_CHARS) {
      merged[index] = `${merged[index]}\n\n${next}`;
      merged.splice(index + 1, 1);
      continue;
    }

    const previous = index > 0 ? merged[index - 1] : null;
    if (previous !== null && codePointLength(previous) + 2 + codePointLength(merged[index]) <= CHUNK_HARD_MAX_CHARS) {
      merged[index - 1] = `${previous}\n\n${merged[index]}`;
      merged.splice(index, 1);
      index = Math.max(0, index - 1);
      continue;
    }

    index += 1;
  }

  return merged;
}

function enforceHardMax(chunks: readonly string[]): string[] {
  const result: string[] = [];
  for (const chunk of chunks) {
    if (codePointLength(chunk) <= CHUNK_HARD_MAX_CHARS) {
      result.push(chunk);
    } else {
      result.push(...splitLongBlock(chunk, CHUNK_HARD_MAX_CHARS));
    }
  }
  return result;
}

/**
 * 把一个非空小节切成块：段落累积到 1,200，代码块 / 表格整体保留，
 * 超过 6,000 才切；最后合并同节内小于 200 的碎片。
 */
export function chunkSection(text: string): string[] {
  if (text.trim() === '') return [];

  const blocks = splitBlocks(text);
  const chunks: string[] = [];
  let paragraphBuffer: string[] = [];
  let paragraphLength = 0;

  const flushParagraphBuffer = () => {
    const merged = paragraphBuffer.join('\n\n').trim();
    paragraphBuffer = [];
    paragraphLength = 0;
    if (merged !== '') chunks.push(merged);
  };

  for (const block of blocks) {
    const blockLength = codePointLength(block.text);

    // 代码块超过 200 字符才独立成块；更短的片段并入段落，避免 94 字符的示例独占一块
    if (block.kind === 'code' && blockLength > CHUNK_MIN_CHARS) {
      flushParagraphBuffer();
      chunks.push(
        ...(blockLength <= ATOMIC_BLOCK_MAX_CHARS ? [block.text] : splitLongBlock(block.text, ATOMIC_BLOCK_MAX_CHARS)),
      );
      continue;
    }

    // 表格超过 1,200 才独立成块；装得下时与段落累积，整表不会被切开
    if (block.kind === 'table' && blockLength > CHUNK_MAX_CHARS) {
      flushParagraphBuffer();
      chunks.push(
        ...(blockLength <= ATOMIC_BLOCK_MAX_CHARS ? [block.text] : splitLongBlock(block.text, ATOMIC_BLOCK_MAX_CHARS)),
      );
      continue;
    }

    if (block.kind === 'prose' && blockLength > CHUNK_MAX_CHARS) {
      flushParagraphBuffer();
      chunks.push(...splitLongBlock(block.text, CHUNK_MAX_CHARS));
      continue;
    }

    const separatorLength = paragraphBuffer.length > 0 ? 2 : 0;
    if (paragraphLength + separatorLength + blockLength > CHUNK_MAX_CHARS) {
      flushParagraphBuffer();
    }
    paragraphBuffer.push(block.text);
    paragraphLength += (paragraphBuffer.length > 1 ? 2 : 0) + blockLength;
  }

  flushParagraphBuffer();
  return enforceHardMax(mergeSmallChunks(chunks));
}

/**
 * 先按 H1/H2/H3 扁平切节，再逐节切块。`title` 只参与 embedding 输入，
 * 切块本身不需要它；保留参数以固定调用契约。
 */
export function buildChunks(title: string, content: string): ChunkDraft[] {
  void title;

  // 折叠块的 `::`/`:::` 围栏只是结构标记：保留标题与正文，只去掉围栏行，避免污染 FTS 与向量输入
  const searchable = content.replace(/^:{2,3}\s?details[ \t]?(.*)$/gm, '$1').replace(/^:{2,3}\s*$/gm, '');
  const sections = splitMarkdownSections(searchable);
  const headingPaths = buildHeadingPaths(sections);
  const drafts: ChunkDraft[] = [];

  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const section = sections[sectionIndex];
    for (const text of chunkSection(section.text)) {
      drafts.push({
        ordinal: drafts.length,
        sectionIndex,
        heading: section.heading,
        headingPath: headingPaths[sectionIndex],
        text,
      });
    }
  }

  return drafts;
}
