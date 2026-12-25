/**
 * 站内检索（`search_article_snippets` 服务端实现）：只查已发布、已建索引的块。
 * 语义向量 + FTS5 关键词双路召回；本模块只做入参校验、额度与错误边界。
 * 本模块拖 `prisma`，只许服务端 import；客户端只用零依赖的 `./shared/contract.ts`。
 */

import { codePointLength } from '@/agent/context/sectionExcerpt';
import { RAG_RESULT_LIMITS } from '@/agent/rag/shared/limits';
import type { RagStore } from '@/agent/rag/shared/store';
import { retrieveChunks } from '@/agent/rag/retrieval/retrieveChunks';
import {
  buildToolFingerprint,
  hasUndeclaredArgumentKeys,
  SEARCH_ARTICLE_SNIPPETS_LIMIT_PARAM,
  SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM,
  SEARCH_ARTICLE_SNIPPETS_TOOL_NAME,
  TOOL_ERROR_CODE,
  type AgentToolDeclaration,
} from './shared/contract';
import type {
  AgentToolEntry,
  PreparedToolCall,
  ToolCallDeps,
  ToolExecution,
} from './registry';

/** 站内检索的上界：校验、截断与当日额度共用这一份 */
export const SEARCH_ARTICLE_SNIPPETS_LIMITS = {
  /** 关键词长度（字符）：太短会命中半篇文章，太长等于把整段正文当查询 */
  queryMinChars: 2,
  queryMaxChars: 80,
  /** 一条命中片段最多多少字符 */
  snippetMaxChars: RAG_RESULT_LIMITS.snippetMaxChars,
  /** 返回条目的硬上限与默认条数 */
  maxResultItems: RAG_RESULT_LIMITS.maxResultItems,
  defaultResultItems: RAG_RESULT_LIMITS.maxResultItems,
  /** 单次结果的总载荷上界；正文靠 `read_other_article_section` 取 */
  resultMaxChars: RAG_RESULT_LIMITS.resultMaxChars,
  /** 每人每天最多几次检索 */
  dailyLimit: 50,
} as const;

/** 「检索文章小节」的工具声明 */
export const searchArticleSnippetsDeclaration: AgentToolDeclaration = {
  type: 'function',
  function: {
    name: SEARCH_ARTICLE_SNIPPETS_TOOL_NAME,
    description:
      '在**本站其它已发布文章**里按语义与关键词混合检索，返回命中的小节标题与原文片段。' +
      '当答案可能不在当前文章里（例如问「站里哪儿讲过 XX」，或当前文章确实没有涉及）时使用。',
    parameters: {
      type: 'object',
      properties: {
        [SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM]: {
          type: 'string',
          description:
            `检索短语或问题，${SEARCH_ARTICLE_SNIPPETS_LIMITS.queryMinChars}~${SEARCH_ARTICLE_SNIPPETS_LIMITS.queryMaxChars} 字。` +
            '语义通道可理解自然语言提问；关键词通道仍建议保留具体术语。',
        },
        [SEARCH_ARTICLE_SNIPPETS_LIMIT_PARAM]: {
          type: 'integer',
          description:
            `返回条数，1~${SEARCH_ARTICLE_SNIPPETS_LIMITS.maxResultItems}，默认 ${SEARCH_ARTICLE_SNIPPETS_LIMITS.defaultResultItems}。`,
        },
      },
      required: [SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM],
      additionalProperties: false,
    },
  },
};

/** 检索结果的组装成品：载荷 + 我们自己的说明 */
export interface SearchArticleSnippetsResult {
  content: string;
  footnote: string | null;
}

/** 非法入参的说明 */
export interface SearchArticleSnippetsArgumentsError {
  ok: false;
  message: string;
}

export type SearchArticleSnippetsArguments =
  | { ok: true; query: string; limit: number }
  | SearchArticleSnippetsArgumentsError;

/** 条数收敛：越界夹到合法区间，不报错 */
export function clampResultItems(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return SEARCH_ARTICLE_SNIPPETS_LIMITS.defaultResultItems;
  }
  const floor = Math.floor(value);
  if (floor < 1) return 1;
  if (floor > SEARCH_ARTICLE_SNIPPETS_LIMITS.maxResultItems) return SEARCH_ARTICLE_SNIPPETS_LIMITS.maxResultItems;
  return floor;
}

/** 校验工具入参；未声明的字段直接拒绝（静默忽略会让模型以为它生效了） */
export function parseSearchArticleSnippetsArguments(raw: unknown): SearchArticleSnippetsArguments {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, message: '入参必须是一个对象。' };
  }

  const record = raw as Record<string, unknown>;
  if (
    hasUndeclaredArgumentKeys(record, [
      SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM,
      SEARCH_ARTICLE_SNIPPETS_LIMIT_PARAM,
    ])
  ) {
    return {
      ok: false,
      message: `入参里有未声明的字段；本工具只接受 ${SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM} 与 ${SEARCH_ARTICLE_SNIPPETS_LIMIT_PARAM}。`,
    };
  }

  const queryValue = record[SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM];
  if (typeof queryValue !== 'string') {
    return { ok: false, message: `缺少 ${SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM} 参数，或它不是字符串。` };
  }

  const query = queryValue.trim();
  const length = codePointLength(query);
  if (length < SEARCH_ARTICLE_SNIPPETS_LIMITS.queryMinChars) {
    return {
      ok: false,
      message: `关键词太短（至少 ${SEARCH_ARTICLE_SNIPPETS_LIMITS.queryMinChars} 字），太短会把半篇文章都算命中。`,
    };
  }
  if (length > SEARCH_ARTICLE_SNIPPETS_LIMITS.queryMaxChars) {
    return {
      ok: false,
      message: `关键词太长（最多 ${SEARCH_ARTICLE_SNIPPETS_LIMITS.queryMaxChars} 字），请传短语而不是整段正文。`,
    };
  }

  return { ok: true, query, limit: clampResultItems(record[SEARCH_ARTICLE_SNIPPETS_LIMIT_PARAM]) };
}

/** 执行一次站内检索；入参必须已经过 `parseSearchArticleSnippetsArguments` */
export async function searchArticleSnippets(
  params: { query: string; limit: number },
  deps: { rag: RagStore; currentArticleId: string | null },
): Promise<SearchArticleSnippetsResult> {
  return retrieveChunks(
    { query: params.query, limit: params.limit, excludeArticleId: deps.currentArticleId },
    { store: deps.rag },
  );
}

/** 入参校验失败的脚注 */
function buildSearchArticleSnippetsInvalidArgumentsFootnote(message: string): string {
  return `【检索失败】${message}请修正后重新调用，或基于已有信息回答。`;
}

/** 校验失败与数据库异常都在这里收口；先校验再查库 */
async function executeSearchArticleSnippets(raw: unknown, deps: ToolCallDeps): Promise<ToolExecution> {
  const parsed = parseSearchArticleSnippetsArguments(raw);
  if (!parsed.ok) {
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      content: '',
      footnote: buildSearchArticleSnippetsInvalidArgumentsFootnote(parsed.message),
    };
  }

  try {
    const result = await searchArticleSnippets(
      { query: parsed.query, limit: parsed.limit },
      { rag: deps.rag, currentArticleId: deps.article.articleId },
    );
    return { status: 'ok', content: result.content, footnote: result.footnote };
  } catch (error) {
    // 不把内部错误文本外传（它可能含表名 / 路径）
    console.error('[Ask Tool] search_article_snippets 执行失败:', error);
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.toolFailed,
      content: '',
      footnote: '【检索失败】站内检索暂时不可用，请基于已有信息回答并说明未能检索。',
    };
  }
}

/** 站内检索：声明 + 纪律 + 当日上界 + 执行 */
export const searchArticleSnippetsToolEntry: AgentToolEntry = {
  declaration: searchArticleSnippetsDeclaration,
  usageGuide:
    '在**本站其它已发布文章**里按语义与关键词混合检索。当前选区与上下文章节能答就**不要**用它 —— ' +
    '每次调用都花用户的 token、也占用站点的检索额度。' +
    '若返回「今日站内检索额度已用完」，**不要重试**，改按已有信息作答并说明。',
  dailyLimit: SEARCH_ARTICLE_SNIPPETS_LIMITS.dailyLimit,
  quotaExhaustedFootnote:
    '【检索失败】今日站内检索额度已用完，**不要再重试**，请仅根据已有信息作答并说明未能检索。',
  prepare(raw: Record<string, unknown>): PreparedToolCall {
    const parsed = parseSearchArticleSnippetsArguments(raw);
    if (!parsed.ok) {
      return {
        ok: false,
        errorCode: TOOL_ERROR_CODE.argumentsInvalid,
        message: buildSearchArticleSnippetsInvalidArgumentsFootnote(parsed.message),
      };
    }
    return {
      ok: true,
      fingerprint: buildToolFingerprint(SEARCH_ARTICLE_SNIPPETS_TOOL_NAME, {
        [SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM]: parsed.query,
        [SEARCH_ARTICLE_SNIPPETS_LIMIT_PARAM]: parsed.limit,
      }),
    };
  },
  execute: executeSearchArticleSnippets,
};
