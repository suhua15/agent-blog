import { clipTextAroundAnchor, codePointLength } from '@/agent/context/sectionExcerpt';
import { RAG_RESULT_LIMITS } from '@/agent/rag/shared/limits';
import type {
  DegradedReason,
  IndexedChunk,
  RetrievedHit,
} from '@/agent/rag/shared/types';

/** 围绕第一个**确实出现在正文里**的查询 token 开窗；一个都没出现则从块首开 */
export function buildSnippet(
  chunk: IndexedChunk,
  queryTokens: readonly string[],
): string {
  // 只认正文里真的出现的 token；标题命中不算，否则窗口会开在空处
  const lowerText = chunk.text.toLowerCase();
  const anchor =
    queryTokens.find((token) => {
      const lowerToken = token.toLowerCase();
      return lowerToken !== '' && lowerText.includes(lowerToken);
    }) ?? '';

  return clipTextAroundAnchor(chunk.text, anchor, RAG_RESULT_LIMITS.snippetMaxChars);
}

/**
 * 装配给模型看的载荷：标题 / 叶子小节名 / 文章 id / 片段。
 * 不输出分数、来源、ordinal、sectionIndex；脚注里只放我们自己的字面量。
 */
export function formatSearchResult(input: {
  hits: readonly RetrievedHit[];
  candidateCount: number;
  degraded: DegradedReason | null;
}): { content: string; footnote: string | null } {
  if (input.hits.length === 0) {
    // 没命中不是错误：工具正常跑完，结论就是站内没有
    return {
      content: '',
      footnote: '【检索结果】站内没有匹配的已发布文章。可以换个关键词再试，或基于已有信息回答。',
    };
  }

  const lines: string[] = [];
  let usedChars = 0;
  let listedCount = 0;
  let truncated = false;

  for (const [index, hit] of input.hits.entries()) {
    // 每条三行抬头（序号 / 叶子小节 / 文章 id）：单行紧凑格式会让模型分不清哪段是小节名、id 指什么
    const itemLines = [
      ...(index > 0 ? [''] : []),
      `[${index + 1}] 文章标题：《${hit.chunk.articleTitle}》`,
      `文章小节：${hit.chunk.heading}`,
      `文章id：${hit.chunk.articleId}`,
      hit.snippet,
    ];
    // 按码点计长；+1 是行间换行符
    const itemChars = itemLines.reduce(
      (total, line) => total + codePointLength(line) + 1,
      0,
    );

    // 至少保留第一条：单条已被 400 字符片段上界封住
    if (index > 0 && usedChars + itemChars > RAG_RESULT_LIMITS.resultMaxChars) {
      truncated = true;
      break;
    }

    lines.push(...itemLines);
    usedChars += itemChars;
    listedCount += 1;
  }

  // 脚注在信封之外，只能拼我们自己的字面量；数字来自入参
  const footnoteParts = [
    `【检索说明】共召回 ${input.candidateCount} 个片段，按相关度与多样性选出前 ${listedCount} 条。`,
    '片段是从原文截取的，不是完整小节；细节请用 read_other_article_section 读原文。',
  ];

  if (input.degraded === 'vector_unavailable') {
    footnoteParts.push('本次仅按关键词匹配（语义检索暂不可用）。');
  } else if (input.degraded === 'vector_disabled') {
    footnoteParts.push('语义检索尚未启用。');
  }
  // 截断说明也只进脚注，不混进载荷
  if (truncated) {
    footnoteParts.push(`结果已按长度截断（上限 ${RAG_RESULT_LIMITS.resultMaxChars} 字符）。`);
  }

  return { content: lines.join('\n'), footnote: footnoteParts.join('') };
}
