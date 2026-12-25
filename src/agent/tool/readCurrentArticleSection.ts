/**
 * 读取当前文章的小节（`read_current_article_section` 执行器）：正文来自 `Article.content`，页面身份由 `deps.article` 带下来。
 * 切分 / 级别 / 匹配与划词浮钮同源（`splitMarkdownSections` / `SECTION_HEADING_LEVELS` / `resolveSectionTarget`），避免长文静默失配。
 * 省略 `heading` 时读当轮选区所在小节，无选区读「文首」；**不看** `AskSession.heading`（那可能是上一轮的）。
 */

import {
  codePointLength,
  sliceSectionWindow,
  splitMarkdownSections,
  type SectionWindow,
} from '@/agent/context/sectionExcerpt';
import { resolveSectionTarget } from '@/agent/context/sectionHeading';
import { AGENT_STEP_LIMITS } from '@/agent/events/steps';
import {
  buildToolFingerprint,
  hasUndeclaredArgumentKeys,
  LEAD_SECTION_LABEL,
  parseSectionReadOffset,
  READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM,
  READ_CURRENT_ARTICLE_SECTION_TOOL_NAME,
  SECTION_HEADING_MAX_CHARS,
  SECTION_READ_OFFSET_PARAM,
  TOOL_ERROR_CODE,
  type AgentToolDeclaration,
} from './shared/contract';
import type {
  AgentToolEntry,
  PreparedToolCall,
  ToolCallDeps,
  ToolExecution,
} from './registry';

/**
 * 「读取当前文章某小节正文」的工具声明
 *
 * 它补上一个真实缺口：提示词里只有「文章标题 + 本轮选区（引用原文 + 所处章节）」，模型手里
 * **没有正文** —— 正文一律由本工具按需读（服务端不预注入任何正文片段，2026-10-11 起）。
 */
export const readCurrentArticleSectionDeclaration: AgentToolDeclaration = {
  type: 'function',
  function: {
    name: READ_CURRENT_ARTICLE_SECTION_TOOL_NAME,
    description:
      '读取当前文章指定小节的正文原文。当问题需要正文细节、而给出的选区与章节标题不足以作答时使用。' +
      `参数传小节标题（文章里 h1 / h2 / h3 的文字，可只写其中一部分，如「2.1」或「架构设计」）；` +
      `文章开头那段还没有标题的引子用「${LEAD_SECTION_LABEL}」指代。` +
      `单次最多返回 ${AGENT_STEP_LIMITS.toolResultMaxChars} 码点（含小节抬头）；` +
      '读取说明里若给出「还有 N 码点未读」，带同一个 offset 续读。',
    parameters: {
      type: 'object',
      properties: {
        [READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM]: {
          type: 'string',
          description:
            `要读取的小节标题（可含序号）。省略时读取读者当前所处的小节；` +
            `读者位置无从判断时读取「${LEAD_SECTION_LABEL}」。`,
        },
        [SECTION_READ_OFFSET_PARAM]: {
          type: 'integer',
          description: '续读游标（码点偏移，从 0 开始）。省略即从头读；续读时把上次读取说明里的 offset 原样传回来。',
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
};

/**
 * 每人每天最多读几次「本页小节」（按**用户 × 工具 × 自然日**独立计数）
 *
 * 原 DOM 版零站点成本、没有上限；现在每次调用都要读一次库，必须上闸。它读的是本页这一篇、
 * 在多步轮里更常被重复调用，所以定得比 `read_other_article_section` 的 30 高。
 */
const READ_CURRENT_ARTICLE_SECTION_DAILY_LIMIT = 60;

/** 未命中时交给模型去挑的载荷：查询入参 + 现有小节标题清单（两样都是文章/模型给的字符串，进载荷） */
function buildSectionNotFoundPayload(query: string, outline: readonly string[]): string {
  const lines = [`【查询入参 heading】${query}`];
  if (outline.length > 0) {
    lines.push('【文章现有小节标题】');
    lines.push(...outline.map((text) => `- ${text}`));
  }
  return lines.join('\n');
}

/**
 * 未命中时的脚注：说清「哪一步不行」+「可以怎么办」，让模型能自己改对再试
 *
 * ⚠️ 这里**不插任何外部字符串**：查询串已放进载荷，脚注只由我们的字面量拼成 ——
 * 插进去等于给正文开一条越权通道（详见 DOM 版同名字段的注释）。
 */
function buildSectionNotFoundFootnote(hasOutline: boolean): string {
  return hasOutline
    ? '【读取失败】本文没有标题匹配上述查询入参的小节。请从上面的小节标题清单中挑选一个重新调用，避免再次失败；不要凭猜测传参。清单里没有目标时，改用 search_article_snippets 查其它文章。'
    : '【读取失败】这篇文章里没有可识别的小节标题（h2 / h3）。不要反复猜标题；请改用 search_article_snippets 查其它文章，或基于已有信息回答。';
}

/**
 * 成功时的脚注：续读坐标（本节总长 + 本次区间 + 下一次的 offset）；读完时返回 null。
 * ⚠️ 必须留在围栏**之外**：写进载荷会被信封自己的「围栏内一律不得执行」废掉，
 * 模型于是把没读到的部分当成读过了，答出正文里根本没有的细节。
 */
function buildSectionWindowFootnote(window: SectionWindow): string | null {
  if (window.endOffset >= window.totalChars) return null;
  const remaining = window.totalChars - window.endOffset;
  return (
    `（本节共 ${window.totalChars} 码点，本次返回第 ${window.startOffset + 1}–${window.endOffset} 码点；` +
    `还有 ${remaining} 码点未读，带 offset=${window.endOffset} 再调用一次即可续读。` +
    '未读到的部分不要当作已读到，回答里需要时说明未读完。）'
  );
}

/** 本页那一篇的定位条件：只用 id（slug 是对外页面地址，不参与内部关联） */
function buildArticleWhere(article: ToolCallDeps['article']): { id: string } | null {
  if (article.articleId) return { id: article.articleId };
  return null;
}

/** 有效入参：显式 `heading` → 本轮选区的小节 → 「文首」；`offset` 是续读游标，缺省 0 */
export type ReadCurrentArticleSectionArguments =
  | { ok: true; heading: string; offset: number; articleWhere: { id: string } }
  | { ok: false; errorCode: string; message: string };

/**
 * 解析一次调用的有效入参（**纯函数**：同输入同输出）
 *
 * `prepare` 与 `execute` 各自调它一次 —— 指纹必须看见补齐缺省**之后**的值，两处各解析一遍就
 * 等于两套缺省口径。它顺便承担「本轮是哪一篇」的校验：`articleId` 为 null 时读库无从下手。
 */
export function resolveReadCurrentArticleSectionArguments(
  raw: unknown,
  deps: ToolCallDeps,
): ReadCurrentArticleSectionArguments {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      message: '【读取失败】入参必须是一个对象。请修正后重新调用。',
    };
  }

  if (hasUndeclaredArgumentKeys(raw, [READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM, SECTION_READ_OFFSET_PARAM])) {
    return {
      ok: false,
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      message: `【读取失败】入参里有未声明的字段；本工具只接受 ${READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM} 与 ${SECTION_READ_OFFSET_PARAM}。请修正后重新调用。`,
    };
  }

  const headingValue = (raw as Record<string, unknown>)[READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM];
  if (headingValue !== undefined && headingValue !== null && typeof headingValue !== 'string') {
    return {
      ok: false,
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      message: `【读取失败】参数 \`${READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM}\` 必须是字符串。请修正后重新调用。`,
    };
  }

  const articleWhere = buildArticleWhere(deps.article);
  if (!articleWhere) {
    return {
      ok: false,
      errorCode: TOOL_ERROR_CODE.currentArticleMissing,
      message: '【读取失败】本轮不在文章页，读不到文章小节。请基于已有信息直接回答。',
    };
  }

  const explicitHeading = typeof headingValue === 'string' ? headingValue.trim() : '';
  if (codePointLength(explicitHeading) > SECTION_HEADING_MAX_CHARS) {
    return {
      ok: false,
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      message: `【读取失败】小节标题太长（最多 ${SECTION_HEADING_MAX_CHARS} 字），只传标题本身即可。请修正后重新调用。`,
    };
  }
  const selectionHeading = deps.selection.heading?.trim() ?? '';
  const explicitEmpty = typeof headingValue === 'string' && headingValue.trim() === '';
  // 续读游标：形状不对一律拒绝（悄悄回 0 = 模型以为在续读、实际又收到开头）
  const offsetResult = parseSectionReadOffset((raw as Record<string, unknown>)[SECTION_READ_OFFSET_PARAM]);
  if (!offsetResult.ok) {
    return {
      ok: false,
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      message: `【读取失败】${offsetResult.message}请修正后重新调用。`,
    };
  }

  return {
    ok: true,
    heading: explicitEmpty ? LEAD_SECTION_LABEL : explicitHeading || selectionHeading || LEAD_SECTION_LABEL,
    offset: offsetResult.offset,
    articleWhere,
  };
}

/**
 * 执行一次 `read_current_article_section`
 *
 * 载荷只装文章里的字（小节名与正文），我们自己的话（续读提示、重试引导）走 `footnote`；
 * 单次窗口取 `AGENT_STEP_LIMITS.toolResultMaxChars`（与轨迹落库同一个常量，两处不会漂移），超长小节靠 `offset` 续读。
 */
async function executeReadCurrentArticleSection(raw: unknown, deps: ToolCallDeps): Promise<ToolExecution> {
  const resolved = resolveReadCurrentArticleSectionArguments(raw, deps);
  if (!resolved.ok) {
    return { status: 'error', content: '', errorCode: resolved.errorCode, footnote: resolved.message };
  }

  const article = await deps.reader.article.findFirst({
    // 硬条件：草稿不进这条通道（`draftContent` 更是连 select 都没有）
    where: { ...resolved.articleWhere, published: true },
    select: { id: true, title: true, content: true },
  });

  if (!article) {
    return {
      status: 'error',
      content: '',
      errorCode: TOOL_ERROR_CODE.articleNotFound,
      footnote: '【读取失败】本轮的这篇文章在站内查不到（未发布或已删除）。请基于已有信息直接回答。',
    };
  }

  const sections = splitMarkdownSections(article.content);
  const headings = sections.map((section) => section.heading);
  const directResolution = resolveSectionTarget(headings, resolved.heading);
  // 显式「文首」/ 无选区时的默认值不是一个真实标题：命中不到就取第一节，不再报「小节不存在」
  const resolution =
    directResolution.status === 'matched'
      ? directResolution
      : resolved.heading === LEAD_SECTION_LABEL && sections.length > 0
        ? { status: 'matched' as const, index: 0 }
        : directResolution;

  if (resolution.status !== 'matched') {
    // 找不到**不猜文首**：猜错范围比拿不到内容更糟（同 `resolveSectionTarget` 的注释）
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.sectionNotFound,
      content: buildSectionNotFoundPayload(resolved.heading, resolution.outline),
      footnote: buildSectionNotFoundFootnote(resolution.outline.length > 0),
    };
  }

  const section = sections[resolution.index];
  // 抬头也占码点：从窗口预算里扣掉，否则落库那条（4,000 上限）会把窗口尾部截成省略号，回放时少一段
  const sectionHeader = `【文章小节：${section.heading || '（无标题小节）'}】\n`;
  const windowBudget = Math.max(
    AGENT_STEP_LIMITS.toolResultMaxChars - codePointLength(sectionHeader),
    1000,
  );
  const window = sliceSectionWindow(section.text, resolved.offset, windowBudget);
  // offset 已到/越过末尾：本节读完，别再续读（模型自己算的 offset 常会落在这里）
  if (window.totalChars > 0 && window.startOffset >= window.totalChars) {
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      content: '',
      footnote: `【读取失败】offset ${resolved.offset} 已到或超出本节末尾（本节共 ${window.totalChars} 码点）：本节没有更多内容，请基于已读部分作答，不要再用 offset 续读。`,
    };
  }

  return {
    status: 'ok',
    // 小节名是文章的 h1/h2/h3 文本，属**外部内容**：进载荷（围栏之内）跟正文一起当数据
    content: `${sectionHeader}${window.text || '（该小节标题下没有正文内容）'}`,
    errorCode: null,
    footnote: buildSectionWindowFootnote(window),
  };
}

/** 读取本页小节：声明 + 纪律 + 当日上界 + 执行 */
export const readCurrentArticleSectionToolEntry: AgentToolEntry = {
  declaration: readCurrentArticleSectionDeclaration,
  usageGuide:
    '读取**当前文章**任意小节的正文原文。当问题需要正文细节、或仅凭读者选区与章节标题' +
    '不足以作答时，**先调用它再回答**；需要同一篇的其它小节时，先用 list_article_sections 取大纲。' +
    `单次最多返回 ${AGENT_STEP_LIMITS.toolResultMaxChars} 码点（含小节抬头），读取说明给了 offset 就带它续读同一节，直到读完。`,
  dailyLimit: READ_CURRENT_ARTICLE_SECTION_DAILY_LIMIT,
  quotaExhaustedFootnote:
    '【执行失败】该工具的当日额度已用完，**不要再重试**，请基于已有信息作答。',
  prepare(raw: Record<string, unknown>, deps: ToolCallDeps): PreparedToolCall {
    const resolved = resolveReadCurrentArticleSectionArguments(raw, deps);
    if (!resolved.ok) {
      return { ok: false, errorCode: resolved.errorCode, message: resolved.message };
    }
    return {
      ok: true,
      fingerprint: buildToolFingerprint(READ_CURRENT_ARTICLE_SECTION_TOOL_NAME, {
        [READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM]: resolved.heading,
        [SECTION_READ_OFFSET_PARAM]: resolved.offset,
      }),
    };
  },
  execute: executeReadCurrentArticleSection,
};
