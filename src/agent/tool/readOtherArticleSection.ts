/**
 * 读取其它文章（`read_other_article_section` 执行器）：按文章 id（+ 小节名）从 `Article.content` 取回正文，补上 `search_article_snippets` 只给线索的缺口。
 * 只读已发布文章（`published: true`，不 select `draftContent`）；切的是 Markdown 源文，分节口径与 `read_current_article_section` 同源。
 * 失败不抛异常：一律作为 `tool/result` 的失败码回填，让模型换参数而不是崩掉整个 run。
 */

import {
  codePointLength,
  sliceSectionWindow,
  splitMarkdownSections,
  type MarkdownSection,
} from '@/agent/context/sectionExcerpt';
import { resolveSectionTarget } from '@/agent/context/sectionHeading';
import {
  ARTICLE_ID_MAX_CHARS,
  buildToolFingerprint,
  hasUndeclaredArgumentKeys,
  parseSectionReadOffset,
  READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM,
  READ_OTHER_ARTICLE_SECTION_HEADING_PARAM,
  READ_OTHER_ARTICLE_SECTION_TOOL_NAME,
  SECTION_HEADING_MAX_CHARS,
  SECTION_READ_OFFSET_PARAM,
  TOOL_ERROR_CODE,
  type AgentToolDeclaration,
} from './shared/contract';
import type { ArticleReadStore } from './shared/articleReadStore';
import type {
  AgentToolEntry,
  PreparedToolCall,
  ToolCallDeps,
  ToolExecution,
} from './registry';

/**
 * 读取其它文章的上界（只归本工具用：校验、装配与当日额度共用这一份）
 *
 * `sectionMaxChars` 与 `AGENT_STEP_LIMITS.toolResultMaxChars` 同为 4,000：两个读小节工具的上限
 * 必须一致，否则同一个模型在不同工具上被测出两种「读不完整」的行为。
 */
export const READ_OTHER_ARTICLE_SECTION_LIMITS = {
  /**
   * 文章 id 长度（字符）
   *
   * 真实 id 是 cuid（约 25 字符）；超长的一定是模型把别的东西（整段正文、URL、slug）塞进来了 ——
   * 那种入参值得在计数之前就如实退回去，而不是拿去查库。
   */
  articleIdMaxChars: ARTICLE_ID_MAX_CHARS,
  /** 小节标题入参的长度上界（同上：超长的不是标题）；与 `read_current_article_section` 共用一处常量 */
  headingMaxChars: SECTION_HEADING_MAX_CHARS,
  /** 单次返回的**正文**上界（字符）：与 `AGENT_STEP_LIMITS.toolResultMaxChars` 统一 4,000 */
  sectionMaxChars: 4000,
  /** 每人每天最多读几篇（用户 × 工具 × 自然日独立计数）：读一篇是按 slug 的主键级查询，成本低于
   * 检索、一轮问答用 1~3 次 ⇒ 30 够十几轮；模块常量而不进 `Setting`（加配置键就欠一个后台入口）。 */
  dailyLimit: 30,
} as const;

/**
 * 「读取其它文章某小节」的工具声明：补上 `search_article_snippets` 之后那一段链路 —— 检索只回「命中小节 +
 * 片段」（线索），本工具按文章 id（+ 小节名）把那一节**正文**取回来，两者合起来才是完整的「站内问答」。
 */
export const readOtherArticleSectionDeclaration: AgentToolDeclaration = {
  type: 'function',
  function: {
    name: READ_OTHER_ARTICLE_SECTION_TOOL_NAME,
    description:
      '读取**本站另一篇已发布文章**指定小节的正文原文。通常先用 search_article_snippets 检索，' +
      '再用它给的 id 与本工具把那一节正文读全 —— 检索只回片段，细节要靠本工具。' +
      `单次最多返回 ${READ_OTHER_ARTICLE_SECTION_LIMITS.sectionMaxChars} 码点（含文章与小节抬头）；` +
      '读取说明里若给出「还有 N 码点未读」，带同一个 offset 续读。',
    parameters: {
      type: 'object',
      properties: {
        [READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM]: {
          type: 'string',
          description:
            '文章 id：search_article_snippets 结果里每条开头的「id:」那一串（形如 cm3xk2…），原样复制。',
        },
        [READ_OTHER_ARTICLE_SECTION_HEADING_PARAM]: {
          type: 'string',
          description:
            '要读的小节标题（可含序号，也可只写其中一部分，如「2.1」或「架构设计」）。' +
            '省略时读取文章第一节（有引子就是引子，否则第一个标题那一节）。',
        },
        [SECTION_READ_OFFSET_PARAM]: {
          type: 'integer',
          description: '续读游标（码点偏移，从 0 开始）。省略即从头读；续读时把上次读取说明里的 offset 原样传回来。',
        },
      },
      required: [READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM],
      additionalProperties: false,
    },
  },
};

/**
 * 一次读取的结论（形状与 `ToolExecution` 一致：执行器直接把它交回去）
 *
 * `errorCode` / `footnote` 是**必填但可空**：本模块自己决定这一趟是成功还是失败，
 * 不用调用方替它猜。
 */
export interface ReadOtherArticleSectionOutcome {
  status: 'ok' | 'error';
  /** 载荷（文章标题、小节标题、正文；错误路径另附大纲）—— 会被 `agentLoop.ts` 围进不可信信封 */
  content: string;
  errorCode: string | null;
  /** 我们自己的话（写在围栏之外）；**不得插入任何外部字符串**（文章标题也不行） */
  footnote: string | null;
}

/** 非法入参的说明（**不回声用户传进来的字符串**，避免把外部文本塞进我们自己的句子） */
export interface ReadOtherArticleSectionArgumentsError {
  ok: false;
  message: string;
}

export type ReadOtherArticleSectionArguments =
  | { ok: true; articleId: string; heading: string | null; offset: number }
  | ReadOtherArticleSectionArgumentsError;

/**
 * 校验工具入参
 *
 * 【三个字段的严格程度不同，这是刻意的】`articleId` 必需（谎报成功等于让模型白花一步）；`heading` 形状不对就当没传（读第一节）；
 * `offset` 形状不对**一律拒绝** —— 悄悄回 0 会让模型以为在续读、实际又收到开头，那是拿假进度换一次不失败。
 */
export function parseReadOtherArticleSectionArguments(raw: unknown): ReadOtherArticleSectionArguments {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, message: '入参必须是一个对象。' };
  }

  const record = raw as Record<string, unknown>;
  if (
    hasUndeclaredArgumentKeys(record, [
      READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM,
      READ_OTHER_ARTICLE_SECTION_HEADING_PARAM,
      SECTION_READ_OFFSET_PARAM,
    ])
  ) {
    return {
      ok: false,
      message: `入参里有未声明的字段；本工具只接受 ${READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM}、${READ_OTHER_ARTICLE_SECTION_HEADING_PARAM} 与 ${SECTION_READ_OFFSET_PARAM}。`,
    };
  }

  // 续读游标：形状不对一律拒绝（悄悄回 0 = 模型以为在续读、实际又收到开头）
  const offsetResult = parseSectionReadOffset(record[SECTION_READ_OFFSET_PARAM]);
  if (!offsetResult.ok) return { ok: false, message: offsetResult.message };
  const offset = offsetResult.offset;

  const articleIdValue = record[READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM];
  if (typeof articleIdValue !== 'string') {
    return { ok: false, message: `缺少 ${READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM} 参数，或它不是字符串。` };
  }

  const articleId = articleIdValue.trim();
  const articleIdLength = codePointLength(articleId);
  if (articleIdLength === 0) {
    return { ok: false, message: `${READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM} 是空的。` };
  }
  if (articleIdLength > READ_OTHER_ARTICLE_SECTION_LIMITS.articleIdMaxChars) {
    return {
      ok: false,
      message: `${READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM} 太长（最多 ${READ_OTHER_ARTICLE_SECTION_LIMITS.articleIdMaxChars} 字），它应当是检索结果里那一串文章 id。`,
    };
  }
  // 空白字符必然不是 id（真实 id 是 cuid，不含空白）：多半是把标题或整句塞进来了
  if (/\s/.test(articleId)) {
    return {
      ok: false,
      message: `${READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM} 里不能有空白字符，请原样使用检索结果里的 id。`,
    };
  }

  const headingValue = record[READ_OTHER_ARTICLE_SECTION_HEADING_PARAM];
  if (headingValue === undefined || headingValue === null) {
    return { ok: true, articleId, heading: null, offset };
  }
  if (typeof headingValue !== 'string') {
    // 形状不对：当没传（读第一节），不因此拒掉这次调用
    return { ok: true, articleId, heading: null, offset };
  }

  const heading = headingValue.trim();
  if (heading.length === 0) return { ok: true, articleId, heading: null, offset };
  if (codePointLength(heading) > READ_OTHER_ARTICLE_SECTION_LIMITS.headingMaxChars) {
    return {
      ok: false,
      message: `小节标题太长（最多 ${READ_OTHER_ARTICLE_SECTION_LIMITS.headingMaxChars} 字），只传标题本身即可。`,
    };
  }

  return { ok: true, articleId, heading, offset };
}

/**
 * 小节大纲：一行装完一篇文章的所有小节名
 *
 * 只在找不到小节时附一次，让模型按名字重挑；成功读取不重复携带，需要目录时用 `list_article_sections`。
 */
function formatOutline(sections: readonly MarkdownSection[]): string {
  return sections.map((section) => section.heading).join(' / ');
}

/** 文章抬头（成功读取只用它，不再重复携带大纲） */
function formatArticleTitle(params: { title: string; articleId: string }): string {
  return `【文章】《${params.title}》（id: ${params.articleId}）`;
}

/** 文章抬头 + 大纲（用于找不到小节、需要模型重新挑名字的路径） */
function formatArticleHeading(params: {
  title: string;
  articleId: string;
  sections: readonly MarkdownSection[];
}): string {
  return `${formatArticleTitle(params)}\n【全部小节】${formatOutline(params.sections)}`;
}

/**
 * 执行一次「读取其它文章」
 *
 * 入参必须**已经过** `parseReadOtherArticleSectionArguments`（端点先校验形状、后计数；顺序见端点注释）。
 */
export async function readOtherArticleSection(
  params: { articleId: string; heading: string | null; offset: number },
  deps: { reader: ArticleReadStore },
): Promise<ReadOtherArticleSectionOutcome> {
  const article = await deps.reader.article.findFirst({
    // 硬条件：草稿不进这条通道（`draftContent` 更是碰都不碰）
    where: { id: params.articleId, published: true },
    select: { id: true, title: true, content: true, updatedAt: true },
  });

  if (!article) {
    // 找不到**不是**系统故障，而是"这个 id 没有对应的已发布文章"这个确定结论 —— 但仍然
    // 标成 error：与「检索没命中」不同，这里几乎总是模型编错了 id（检索回的是真 id），
    // 标成 ok 会让它以为读到了什么、据此作答。footnote 里给出可执行的两条出路。
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.articleNotFound,
      content: '',
      footnote:
        '【读取失败】站内没有这个 id 对应的**已发布**文章（草稿也读不到）。' +
        '请改用检索结果里原样的 id 重新调用，或另外检索一次；不要重复用同一个标识。',
    };
  }

  const sections = splitMarkdownSections(article.content);
  if (sections.length === 0) {
    // 文章存在但正文是空的：这是事实结论，不是失败（标 error 会让连续失败护栏提前收尾）
    return {
      status: 'ok',
      errorCode: null,
      content: formatArticleHeading({ title: article.title, articleId: article.id, sections }),
      footnote: '【读取说明】这篇文章没有正文内容。可以另外检索，或基于已有信息回答。',
    };
  }

  /**
   * 目标小节：给了名字就按六级匹配器找，省略则读**第一节**
   *
   * 省略时不读「文首」而是读第一节（有引子就是引子，否则第一个标题那一节）：
   * 调用方这个时候没给任何定位信息，而「第一个标题之前的那段引子」在某些文章里是空的 ——
   * 用 `resolveSectionTarget` 去匹配一个我们替它挑的名字，失败了还得再编一套兜底。
   */
  let targetIndex = 0;
  if (params.heading) {
    const resolution = resolveSectionTarget(
      sections.map((section) => section.heading),
      params.heading,
    );
    if (resolution.status !== 'matched') {
      // 找不到**不猜第一节**：猜错范围比拿不到内容更糟（同 `resolveSectionTarget` 的注释）。
      // 把大纲交回去（它是文章里的数据 → 进载荷、被围栏围住），让模型自己挑对名字再来。
      return {
        status: 'error',
        errorCode: TOOL_ERROR_CODE.sectionNotFound,
        content: formatArticleHeading({ title: article.title, articleId: article.id, sections }),
        footnote:
          '【读取失败】这篇文章里没有匹配该名字的小节 —— 上面已给出它的全部分节。' +
          '请从中挑一个原样的名字重新调用本工具，或基于已有信息作答。',
      };
    }
    targetIndex = resolution.index;
  }

  const section = sections[targetIndex];
  const sectionText = section.text.trim();

  if (!sectionText) {
    return {
      status: 'ok',
      errorCode: null,
      content: `${formatArticleTitle({ title: article.title, articleId: article.id })}\n【本节】${section.heading}`,
      footnote:
        '【读取说明】这一节的标题下没有正文。需要换节时先调用 list_article_sections 取大纲，或基于已有信息回答。',
    };
  }

  // 单次只给一段：长小节靠 offset 续读（围绕某个词开窗是检索的事，不是读整节的事）
  // 抬头也占码点：从窗口预算里扣掉，否则落库那条（4,000 上限）会把窗口尾部截成省略号，回放时少一段
  const contentHead = [
    formatArticleTitle({ title: article.title, articleId: article.id }),
    `【本节】${section.heading}`,
    '【正文】',
  ].join('\n');
  const windowBudget = Math.max(
    // 抬头 + 它与正文之间那个换行都占码点
    READ_OTHER_ARTICLE_SECTION_LIMITS.sectionMaxChars - codePointLength(contentHead) - 1,
    1000,
  );
  const window = sliceSectionWindow(sectionText, params.offset, windowBudget);
  // offset 已到/越过末尾：本节读完，别再续读（模型自己算的 offset 常会落在这里）
  if (window.startOffset >= window.totalChars) {
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      content: '',
      footnote: `【读取失败】offset ${params.offset} 已到或超出该节末尾（该节共 ${window.totalChars} 码点）：该节没有更多内容，请基于已读部分作答，不要再用 offset 续读。`,
    };
  }

  const content = `${contentHead}\n${window.text}`;

  const footnoteParts = ['【读取说明】上面是这一节的正文原文。'];
  if (window.endOffset < window.totalChars) {
    footnoteParts.push(
      `该节共 ${window.totalChars} 码点，本次返回第 ${window.startOffset + 1}–${window.endOffset} 码点；` +
        `还有 ${window.totalChars - window.endOffset} 码点未读，带 offset=${window.endOffset} 再调用一次即可续读，` +
        '未读到的部分不要在回答里当作已读到。',
    );
  }
  footnoteParts.push('需要同一篇的其它小节时，先调用 list_article_sections 取大纲，再按标题读。');

  return { status: 'ok', errorCode: null, content, footnote: footnoteParts.join('') };
}

/** 入参校验失败的脚注（措辞与搬过来之前逐字一致；`message` 由校验函数给，绝不含外部字符串） */
function buildReadOtherArticleSectionInvalidArgumentsFootnote(message: string): string {
  return `【读取失败】${message}请修正后重新调用，或基于已有信息回答。`;
}

/**
 * 执行一次「读取其它文章」：校验失败与 DB 异常都在这里收口（搬自旧的服务端执行器）
 *
 * `readOtherArticleSection` 自己决定这一趟是成功还是失败（找不到文章 / 找不到小节都是**结论**），原样交回去；
 * 只有数据库异常才在这里转成 `tool_failed`，并且不把内部错误文本外传。
 */
async function executeReadOtherArticleSection(raw: unknown, deps: ToolCallDeps): Promise<ToolExecution> {
  const parsed = parseReadOtherArticleSectionArguments(raw);
  if (!parsed.ok) {
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.argumentsInvalid,
      content: '',
      footnote: buildReadOtherArticleSectionInvalidArgumentsFootnote(parsed.message),
    };
  }

  try {
    return await readOtherArticleSection(
      { articleId: parsed.articleId, heading: parsed.heading, offset: parsed.offset },
      deps,
    );
  } catch (error) {
    // 数据库异常：如实报失败，但**不把内部错误文本外传**（它可能含表名 / 路径）
    console.error('[Ask Tool] read_other_article_section 执行失败:', error);
    return {
      status: 'error',
      errorCode: TOOL_ERROR_CODE.toolFailed,
      content: '',
      footnote: '【读取失败】文章读取暂时不可用，请基于已有信息回答并说明未能读取原文。',
    };
  }
}

/** 读取其它文章：声明 + 纪律 + 当日上界 + 执行 */
export const readOtherArticleSectionToolEntry: AgentToolEntry = {
  declaration: readOtherArticleSectionDeclaration,
  usageGuide:
    '在检索给出某篇文章的 id 与小节名之后，用它把那一节的**正文**读全（检索只回片段）。' +
    '一次读一节；同一篇要读多节时，先用 list_article_sections 取大纲，再按名字逐节调用，' +
    `**不要**用同一个 id 反复读同一节；单次最多 ${READ_OTHER_ARTICLE_SECTION_LIMITS.sectionMaxChars} 码点（含抬头），` +
    '读取说明给了 offset 就带它续读同一节。',
  dailyLimit: READ_OTHER_ARTICLE_SECTION_LIMITS.dailyLimit,
  quotaExhaustedFootnote:
    '【读取失败】今日文章读取额度已用完，**不要再重试**，请仅根据已有信息作答并说明未能读取原文。',
  prepare(raw: Record<string, unknown>): PreparedToolCall {
    const parsed = parseReadOtherArticleSectionArguments(raw);
    if (!parsed.ok) {
      return {
        ok: false,
        errorCode: TOOL_ERROR_CODE.argumentsInvalid,
        message: buildReadOtherArticleSectionInvalidArgumentsFootnote(parsed.message),
      };
    }
    return {
      ok: true,
      fingerprint: buildToolFingerprint(READ_OTHER_ARTICLE_SECTION_TOOL_NAME, {
        [READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM]: parsed.articleId,
        [READ_OTHER_ARTICLE_SECTION_HEADING_PARAM]: parsed.heading,
        [SECTION_READ_OFFSET_PARAM]: parsed.offset,
      }),
    };
  },
  execute: executeReadOtherArticleSection,
};
