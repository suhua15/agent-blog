/**
 * 列出指定文章的小节标题（`list_article_sections` 执行器）：只返回大纲（标题 + 各节码点数），不返回正文。
 * 只读已发布文章；正文仍由两个 read 工具按需读取，避免每次读正文都重复携带整篇大纲。
 */

import { codePointLength, splitMarkdownSections } from '@/agent/context/sectionExcerpt';
import { AGENT_STEP_LIMITS } from '@/agent/events/steps';
import {
  ARTICLE_ID_MAX_CHARS,
  buildToolFingerprint,
  hasUndeclaredArgumentKeys,
  LIST_ARTICLE_SECTIONS_ARTICLE_ID_PARAM,
  LIST_ARTICLE_SECTIONS_TOOL_NAME,
  TOOL_ERROR_CODE,
  type AgentToolDeclaration,
} from './shared/contract';
import type {
  AgentToolEntry,
  PreparedToolCall,
  ToolCallDeps,
  ToolExecution,
} from './registry';

/** 列出文章小节的上界：入参校验与当日额度共用 */
export const LIST_ARTICLE_SECTIONS_LIMITS = {
  dailyLimit: 60,
} as const;

/** 「列出指定文章的小节」的工具声明 */
export const listArticleSectionsDeclaration: AgentToolDeclaration = {
  type: 'function',
  function: {
    name: LIST_ARTICLE_SECTIONS_TOOL_NAME,
    description:
      '列出**一篇已发布文章**的全部小节标题与各节正文字数（码点），不返回正文。' +
      '不知道一篇文章有哪些小节、或准备连续读同一篇的多个小节时先用它 —— 有了字数就能判断哪一节要分几次读；' +
      '正文仍用 read_current_article_section / read_other_article_section 读取。',
    parameters: {
      type: 'object',
      properties: {
        [LIST_ARTICLE_SECTIONS_ARTICLE_ID_PARAM]: {
          type: 'string',
          description:
            '文章 id：当前文章见系统提示词的【当前文章 id】；其它文章用 search_article_snippets 返回的 id，原样复制。',
        },
      },
      required: [LIST_ARTICLE_SECTIONS_ARTICLE_ID_PARAM],
      additionalProperties: false,
    },
  },
};

export type ListArticleSectionsArguments =
  | { ok: true; articleId: string }
  | { ok: false; message: string };

/** 校验入参：只接受一个 `articleId`，长度按真实文章 id 收口 */
export function parseListArticleSectionsArguments(raw: unknown): ListArticleSectionsArguments {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, message: '入参必须是一个对象。' };
  }
  const record = raw as Record<string, unknown>;
  if (hasUndeclaredArgumentKeys(record, [LIST_ARTICLE_SECTIONS_ARTICLE_ID_PARAM])) {
    return { ok: false, message: '本工具只接受 articleId。' };
  }
  const value = record[LIST_ARTICLE_SECTIONS_ARTICLE_ID_PARAM];
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, message: 'articleId 必须是非空字符串。' };
  }
  const articleId = value.trim();
  if (articleId.length > ARTICLE_ID_MAX_CHARS) {
    return { ok: false, message: `articleId 太长（最多 ${ARTICLE_ID_MAX_CHARS} 字）。` };
  }
  return { ok: true, articleId };
}

/** 大纲的一节：标题 + 正文码点数（让模型先算清要读几次，不用盲读） */
interface OutlineSection {
  heading: string;
  chars: number;
}

/** 读取文章并按标题列出大纲（含各节码点数）；找不到/读失败都由调用方转成工具错误 */
async function readArticleOutline(
  articleId: string,
  deps: ToolCallDeps,
): Promise<{ title: string; sections: readonly OutlineSection[]; totalChars: number } | null> {
  const article = await deps.reader.article.findFirst({
    where: { id: articleId, published: true },
    select: { title: true, content: true },
  });
  if (!article) return null;
  const sections = splitMarkdownSections(article.content)
    .filter((section) => section.heading.length > 0)
    .map((section) => ({ heading: section.heading, chars: codePointLength(section.text) }));
  const totalChars = sections.reduce((sum, section) => sum + section.chars, 0);
  return { title: article.title, sections, totalChars };
}

function buildOutlineContent(params: {
  articleId: string;
  title: string;
  sections: readonly OutlineSection[];
  totalChars: number;
}): string {
  const lines = [
    `【文章】《${params.title}》（id: ${params.articleId}）`,
    `【全部小节】共 ${params.sections.length} 节，正文合计 ${params.totalChars} 码点`,
  ];
  if (params.sections.length === 0) {
    lines.push('（没有可识别的小节标题）');
  } else {
    lines.push(...params.sections.map((section) => `- ${section.heading}（${section.chars} 码点）`));
  }
  return lines.join('\n');
}

async function executeListArticleSections(raw: unknown, deps: ToolCallDeps): Promise<ToolExecution> {
  const parsed = parseListArticleSectionsArguments(raw);
  if (!parsed.ok) {
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      content: '',
      footnote: `【读取失败】${parsed.message}请修正后重新调用，或基于已有信息回答。`,
    };
  }

  try {
    const article = await readArticleOutline(parsed.articleId, deps);
    if (!article) {
      return {
        status: 'error',
        errorCode: TOOL_ERROR_CODE.articleNotFound,
        content: '',
        footnote:
          '【读取失败】站内没有这个 id 对应的**已发布**文章。请改用当前文章 id 或检索结果里原样的 id；不要重复用同一个标识。',
      };
    }
    return {
      status: 'ok',
      content: buildOutlineContent({ articleId: parsed.articleId, ...article }),
      errorCode: null,
      footnote:
        '【读取说明】上面是文章的全部小节标题，括号里是该节正文的码点数。' +
        `单次读取最多 ${AGENT_STEP_LIMITS.toolResultMaxChars} 码点（含抬头），超过的节按读取说明里的 offset 分次续读。` +
        '需要正文时，用对应的小节标题调用 read_current_article_section 或 read_other_article_section。',
    };
  } catch (error) {
    console.error('[Ask Tool] list_article_sections 执行失败:', error);
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.toolFailed,
      content: '',
      footnote: '【读取失败】文章目录读取暂时不可用，请基于已有信息回答并说明未能读取原文。',
    };
  }
}

/** 列出指定文章的小节：声明 + 纪律 + 当日上界 + 执行 */
export const listArticleSectionsToolEntry: AgentToolEntry = {
  declaration: listArticleSectionsDeclaration,
  usageGuide:
    '列出**一篇已发布文章**的全部小节标题与各节码点数，不返回正文。' +
    '不确定有哪些小节、或准备连续读同一篇的多个小节时先用它；' +
    '不要对同一篇文章反复列目录。当前文章 id 见系统提示词的【当前文章 id】。',
  dailyLimit: LIST_ARTICLE_SECTIONS_LIMITS.dailyLimit,
  quotaExhaustedFootnote:
    '【读取失败】今日目录读取额度已用完，**不要再重试**，请仅根据已有信息作答并说明未能读取原文。',
  prepare(raw: Record<string, unknown>): PreparedToolCall {
    const parsed = parseListArticleSectionsArguments(raw);
    if (!parsed.ok) {
      return { ok: false, errorCode: TOOL_ERROR_CODE.argumentsInvalid, message: parsed.message };
    }
    return {
      ok: true,
      fingerprint: buildToolFingerprint(LIST_ARTICLE_SECTIONS_TOOL_NAME, { articleId: parsed.articleId }),
    };
  },
  execute: executeListArticleSections,
};
