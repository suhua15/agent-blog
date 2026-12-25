/**
 * 小节标题的归一化与匹配（纯函数：无 DOM、无 IO、无时钟）
 *
 * 【为什么它在公共层】
 * 「这段文字属于文章的哪一节」有多个消费者，而它们**必须给出同一个答案**：
 * - 客户端：划词浮钮（`AskSelectionPopover`）按渲染后的 DOM 算出章节名 —— 这是它**唯一**的产出方
 *   （服务端不再复核，2026-10-11）
 * - 服务端工具：`read_current_article_section` 的匹配器（`resolveSectionTarget`）要用同一份口径，
 *   否则「浮钮说在这一节、工具却找不到这一节」会在长文里静默失配
 * 各写一份归一化，就会出现「一边找得到这一节、另一边找不到」这类只在真实内容上暴露的失配。
 * （摆放规则：两路公共的纯逻辑不引服务端依赖。）
 *
 * 【小节口径：服务端与浏览器共用这一份】
 * - `h1` / `h2` / `h3` **都是**小节边界，且**任意级别都截断上一节**（见 `SECTION_HEADING_LEVELS`）
 * - `h4` 及以下**不是**边界：四级标题多是段落级强调，当小节会把一节切得太碎
 * - 第一个标题之前的引子也算一节，名为 `LEAD_SECTION_LABEL`（出处 `tool/shared/contract.ts`）
 * - h1 也是内容所在，不是「文档标题」这个例外项
 *
 * ⚠️ 划词浮钮（`AskSelectionPopover`）**也统一到本口径**（2026-10-07 起，含「文首」）：它算出的
 * 名字必须与服务端工具（`read_current_article_section`）匹配到的**同一节**上，口径窄一寸就会在 h1 / 文首选区上错位。
 * ⚠️ 站点目录用的是 `h2 / h3 / h4`（`ArticleReadStore` 的 `tocDepth*`），**不同且不打算统一** ——
 * 目录要跳转锚点，这里要正文范围。
 */

/**
 * 构成小节的标题级别
 *
 * 只留这一个事实来源：DOM 侧的选择器由它派生（`buildHeadingSelector`），
 * Markdown 侧的切分正则也由它派生 —— 否则「两边各写一份级别」迟早对不上。
 */
export const SECTION_HEADING_LEVELS: readonly number[] = [1, 2, 3];

/** 由级别派生 DOM 选择器（`[1,2,3]` → `'h1, h2, h3'`） */
export function buildHeadingSelector(levels: readonly number[]): string {
  return levels.map((level) => `h${level}`).join(', ');
}

/**
 * 通用**行内文本**归一化：压平空白 + 去首尾空白 + 剥内联 Markdown 标记
 *
 * 标题与「在正文里找划词引文」共用这一份 —— 划词拿到的是**渲染文本**，
 * 而正文源文里带着 `**` / `` ` `` / 链接，不归一化就会找不到（见下面 `stripHeadingInlineMarkup`）。
 */
export function normalizeInlineText(raw: string): string {
  return stripHeadingInlineMarkup(raw.replace(/\s+/g, ' ')).trim();
}

/**
 * 标题归一化 = 通用行内归一化 + 去掉行首可能残留的 `#`
 *
 * 归一化必须**比对的两边都做一遍**，否则「2.1 架构设计」与「2.1　架构设计」会被判成两个小节。
 *
 * ⚠️ 顺序不能反：先压空白再去 `#`，遇到「  # 2.1 架构设计」就剥不掉 —— 见 `normalizeInlineText`。
 */
export function normalizeHeadingText(raw: string): string {
  return normalizeInlineText(raw)
    .replace(/^#+\s*/, '')
    .trim();
}

/**
 * 剥掉标题文本里的**内联** Markdown 标记
 *
 * 【为什么必须有这条，而不是可选的润色】
 * 2026-09-17 在真实内容上发现：标题源文是 `# **测试标题1Axios.CancelToken**`，
 * 服务端按行抓到的标题带 `**`，而浏览器 `textContent` 给的是**不带** `**` 的渲染文本
 * —— 两条串永远匹配不上，「回退按标题文本匹配」那条分支一出生就是死的。
 *
 * 【只剥「成对且闭合」的标记】
 * 单个 `*` / `_` 常常是字面量（`5 * 3 的算法`、`snake_case`），只有成对出现才替换。
 * 更关键的是：**两边都过同一个函数**，于是即使标题里真有字面量星号，
 * 也不会出现「只在一侧被剥掉」的偏斜 —— 这是这个粗暴实现能站住的唯一理由。
 *
 * 局限（想清楚再改这里）：它不解析 Markdown 优先级，`` `**x**` `` 这类
 * 「代码段里包着强调符」会被一并压成 `x`；但因为 DOM 侧拿到的是 `` **x** ``、
 * 过同一个函数后同样是 `x`，两边仍然一致。
 */
export function stripHeadingInlineMarkup(raw: string): string {
  return (
    raw
      // 行内代码：`` `x` ``
      .replace(/`([^`]+)`/g, '$1')
      // 加粗 / 斜体：先长后短，否则 `**` 会被 `*` 先吃掉
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      // 链接与图片：留下可见文字
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      // 转义：`\*` 渲染出来就是一个星号
      .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
  );
}

/**
 * 标题**主体**：去掉行首序号（`1` / `2.1` / `3.4.1`）与紧随的分隔符
 *
 * 只给**宽松匹配**用。模型很少原样抄标题，常见写法是「架构设计（上）」甚至「架构设计」——
 * 与「2.1 架构设计」的序号天然对不上，只有比对主体才认得出来是同一节。
 */
export function stripHeadingSerial(text: string): string {
  return text.replace(/^\d+(?:\.\d+)*\s*[.、:：)\]]?\s*/, '').trim();
}

/** 小节匹配结果：命中下标，或未命中（附全文大纲，让调用方/模型能自己改对参数） */
export type SectionTargetResolution = { status: 'matched'; index: number } | { status: 'not_found'; outline: string[] };

/**
 * 在文章的小节标题里定位目标小节
 *
 * 【匹配优先级：从严格到宽松，命中即返回】
 * 1. 完全相同；
 * 2. 标题以查询串开头（只写了「2.1」，实际标题是「2.1 架构设计」）；
 * 3. 标题包含查询串（漏写了后缀）；
 * 4. 查询串包含某个标题（把标题裹进了自己的话里）；
 * 5. 去掉序号后的**主体完全相同**；
 * 6. 主体互相包含（写「架构设计（上）」，标题是「2.1 架构设计」）。
 *
 * 查询串由**调用方**定好（模型显式指定 → 读者所处章节 → 文首），这里只管在标题列表里找。
 * 找不到时**不猜第一个小节** —— 猜错范围比拿不到内容更糟，改为把大纲交回去让调用方重挑。
 */
export function resolveSectionTarget(
  headingTexts: string[],
  query: string | null | undefined,
): SectionTargetResolution {
  // 归一化 标题文本，去掉所有样式，只留文字
  const normalizedTexts = headingTexts.map(normalizeHeadingText);
  const outline = normalizedTexts.filter((text) => text.length > 0);

  // 归一化 查询串，去掉所有样式，只留文字
  const normalizedQuery = normalizeHeadingText(query ?? '');
  if (!normalizedQuery) return { status: 'not_found', outline };

  // 全部转成小写
  const lowerQuery = normalizedQuery.toLowerCase();
  const lowerTexts = normalizedTexts.map((text) => text.toLowerCase());

  // 标题包含查询串，匹配
  const exactIndex = lowerTexts.indexOf(lowerQuery);
  if (exactIndex >= 0) return { status: 'matched', index: exactIndex };

  // 标题以查询串开头，匹配
  const startsWithIndex = lowerTexts.findIndex((text) => text.startsWith(lowerQuery));
  if (startsWithIndex >= 0) return { status: 'matched', index: startsWithIndex };

  // 标题包含查询串，匹配
  const containsQueryIndex = lowerTexts.findIndex((text) => text.includes(lowerQuery));
  if (containsQueryIndex >= 0) return { status: 'matched', index: containsQueryIndex };

  // 查询串包含某个标题，匹配
  const insideQueryIndex = lowerTexts.findIndex((text) => text.length > 0 && lowerQuery.includes(text));
  if (insideQueryIndex >= 0) return { status: 'matched', index: insideQueryIndex };

  // 宽松兜底：序号两边通常对不上，改比主体
  const lowerCores = lowerTexts.map(stripHeadingSerial);
  const lowerCoreQuery = stripHeadingSerial(lowerQuery);
  if (!lowerCoreQuery) return { status: 'not_found', outline };

  // 去掉序号后，主体完全相同，匹配
  const coreExactIndex = lowerCores.indexOf(lowerCoreQuery);
  if (coreExactIndex >= 0) return { status: 'matched', index: coreExactIndex };

  // 主体互相包含，匹配
  const coreIncludesIndex = lowerCores.findIndex(
    (text) => text.length > 0 && (text.includes(lowerCoreQuery) || lowerCoreQuery.includes(text)),
  );
  if (coreIncludesIndex >= 0) return { status: 'matched', index: coreIncludesIndex };

  return { status: 'not_found', outline };
}
