/**
 * Agent 工具的**零依赖字面量**：工具名 / 入参名 / 错误码 / 「文首」
 *
 * 客户端三处只 import 本模块：声明与执行已合成对象（`registry.ts` 与各工具文件），那两份拖着
 * `prisma` 类型，进不了浏览器包；工具名与错误码是线上契约，集中在这里、不许就地手写字面量。
 */

/** OpenAI 兼容的工具声明（上游 `tools` 字段要的就是它的形状） */
export interface AgentToolDeclaration {
  type: 'function';
  function: {
    name: string;
    description: string;
    /** JSON Schema；构造上只用到 object / properties / required / additionalProperties */
    parameters: Record<string, unknown>;
  };
}

/** 工具执行失败时的分类码（落 `tool/result` 的 `error.code`，必须是 `normalizeErrorCode` 认的小写下划线形态） */
export const TOOL_ERROR_CODE = {
  /** 模型调了一个本轮**没有声明**的工具（多半是幻觉出来的名字） */
  unknownTool: 'tool_unknown',
  /** 入参不是合法 JSON（上游流式分片拼不回一个对象） */
  argumentsUnparsable: 'tool_arguments_unparsable',
  /** 入参是合法 JSON，但字段类型不对 */
  argumentsInvalid: 'tool_arguments_invalid',
  /** 页面上找不到文章正文根节点（非文章页，或正文尚未渲染完） */
  articleRootNotFound: 'article_root_not_found',
  /** 文章里没有匹配的小节标题 */
  sectionNotFound: 'section_not_found',
  /** 站内没有这个 id 的**已发布**文章（模型编了一个标识，或那篇还没发布） */
  articleNotFound: 'article_not_found',
  /**
   * 本轮不在文章页，服务端无从知道要读哪一篇的正文
   *
   * 它取代了 DOM 版的 `articleRootNotFound` —— 服务端没有 DOM，判据只剩「本轮是哪一篇文章」。
   */
  currentArticleMissing: 'current_article_missing',
  /** 同一轮里第 3 次用同样入参调同一个工具：指纹去重拒绝执行（不是失败，是防模型原地打转） */
  toolDuplicateCall: 'tool_duplicate_call',
  /** 这个工具的**当日站点资源额度**已用完（不是失败，是降级：本轮退化为纯问答） */
  toolQuotaExhausted: 'tool_quota_exhausted',
  /** 端点不可达 / 5xx / 超时：服务端工具没跑起来 */
  toolUnavailable: 'tool_unavailable',
  /** 工具在服务端执行时报错（查询本身失败，而不是没命中） */
  toolFailed: 'tool_failed',
} as const;

/** 读取当前文章小节的工具名（模型可见的契约名） */
export const READ_CURRENT_ARTICLE_SECTION_TOOL_NAME = 'read_current_article_section';

/** 读取当前文章小节的入参名 —— 工具名与参数名一起定，避免执行器里再散落一个字面量 */
export const READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM = 'heading';

/**
 * 「文首」小节的名字：第一个标题之前的引子段落
 *
 * 它必须有个名字，否则文章开头的正文**无从寻址**（模型只能按标题点名要小节，而开头那段没标题）。
 * 2026-09-16 真实踩到：读者选中的正文正好在文首，而工具只认 h2 / h3，模型被迫去读末尾两节无关内容。
 */
export const LEAD_SECTION_LABEL = '文首';

/** 站内检索的工具名（模型可见的契约名） */
export const SEARCH_ARTICLE_SNIPPETS_TOOL_NAME = 'search_article_snippets';

/** 站内检索的入参名（与工具名一起定义，避免执行器与校验处各自手写字面量） */
export const SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM = 'query';
export const SEARCH_ARTICLE_SNIPPETS_LIMIT_PARAM = 'limit';

/** 读取其它文章小节的工具名（模型可见的契约名） */
export const READ_OTHER_ARTICLE_SECTION_TOOL_NAME = 'read_other_article_section';

/** 读取其它文章小节的入参名（与工具名一起定义，避免执行器与校验处各自手写字面量） */
export const READ_OTHER_ARTICLE_SECTION_ARTICLE_ID_PARAM = 'articleId';
export const READ_OTHER_ARTICLE_SECTION_HEADING_PARAM = 'heading';

/** 列出指定文章全部小节标题的工具名（模型可见的契约名） */
export const LIST_ARTICLE_SECTIONS_TOOL_NAME = 'list_article_sections';

/** 列出文章小节的入参名 —— 只有一个 `articleId` */
export const LIST_ARTICLE_SECTIONS_ARTICLE_ID_PARAM = 'articleId';

/** 文章 id 的入参上界：真实 cuid 约 25 字符，超长多半是整段正文或 URL */
export const ARTICLE_ID_MAX_CHARS = 64;

/**
 * 两个读小节工具共用的「小节标题」入参上界（码点）
 *
 * 超长的一定不是标题；两处必须同值，否则同一个模型会在两个工具上得到不同结果。
 */
export const SECTION_HEADING_MAX_CHARS = 120;

/** 入参里是否有未声明的字段：静默忽略会让模型以为它生效了，所以一律拒绝 */
export function hasUndeclaredArgumentKeys(record: object, allowed: readonly string[]): boolean {
  return Object.keys(record).some((key) => !allowed.includes(key));
}

/**
 * 两个读小节工具共用的「续读游标」入参名（码点偏移，省略 = 从头读）
 *
 * 单次返回有上界，超长小节必须能分次读 —— 没有它，模型只能拿到前四千码点然后声明「没读到」。
 */
export const SECTION_READ_OFFSET_PARAM = 'offset';

/** 续读游标的解析结论（`message` 只含我们自己的话，绝不回声模型传进来的值） */
export type SectionReadOffsetResult = { ok: true; offset: number } | { ok: false; message: string };

/**
 * 解析续读游标：省略 / null → 0；只接受非负安全整数。
 * 形状不对**一律报错而不是当没传** —— 悄悄回到 0 会让模型以为它在读后半节，实际又收到开头。
 * 「是否超出本节长度」要在拿到正文之后才能判，见 `sliceSectionWindow`。
 */
export function parseSectionReadOffset(raw: unknown): SectionReadOffsetResult {
  if (raw === undefined || raw === null) return { ok: true, offset: 0 };
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    return {
      ok: false,
      message: `参数 \`${SECTION_READ_OFFSET_PARAM}\` 必须是非负整数（码点偏移，省略表示从头读）。`,
    };
  }
  return { ok: true, offset: raw };
}

/**
 * 本轮调用的**语义指纹**：工具名 + 补齐缺省后的有效参数（键排序后 JSON）
 *
 * 它住在这里（而不是 `registry.ts`）是为了不让工具文件为了它反过来 import 闸门模块 ——
 * 那会绕成 `registry → 工具 → registry` 的值循环。只用标准库，不引第三方。
 */
export function buildToolFingerprint(
  toolName: string,
  effectiveArguments: Record<string, unknown>,
): string {
  const sorted = Object.fromEntries(
    Object.entries(effectiveArguments).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  );
  return `${toolName}|${JSON.stringify(sorted)}`;
}
