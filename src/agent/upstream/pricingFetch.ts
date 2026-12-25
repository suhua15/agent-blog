/**
 * 从各厂商官方定价页抓取单价（**仅服务端**）
 *
 * 【为什么按厂商注册解析器】
 * 各厂商定价页的版式**毫无共同点**：DeepSeek 是 `<table>` 里的「时段 × 模型」两列矩阵，
 * 通义千问 / OpenAI 是完全不同的页面结构。所以不存在一份通用解析器 ——
 * **每接一家就要为它单独写一个解析器并在这里注册**。
 * 没注册的厂商，界面上会禁用「刷新」并说明原因，而不是给个填了也解析不了的地址。
 *
 * 【为什么必须严格校验】
 * 抓取天然脆弱：官方改版、改文案、加模型列都会让解析结果变形。
 * **一个静默写错的价目表比没有价目表更糟** —— 它会让所有费用显示都错，而且没人发现。
 * 所以本模块的约定是：**任何一处对不上就整体失败，绝不返回「部分可用」的结果**，
 * 并把页面原文片段交回后台，让站长能人工核对或手工填写。
 *
 * 【DeepSeek 页面结构（2026-09-14 核对）】
 * 中文页 https://api-docs.deepseek.com/zh-cn/quick_start/pricing 是**服务端渲染**的：
 * ```
 * <tr><td>模型</td><td>deepseek-flash (1)</td><td>deepseek-v4-pro (2)</td></tr>
 * ...
 * <tr><td rowspan="2">百万tokens输入（缓存命中）</td><td>空闲时段</td><td>0.02元</td><td>0.15元</td></tr>
 * <tr><td>高峰时段</td><td>0.04元</td><td>0.30元</td></tr>
 * ```
 *
 * ⚠️ 必须用**中文页**而不是英文页：只有中文页以「元」计价，英文页是美元。
 */

import {
  DEFAULT_PROVIDER_MODELS,
  type ModelPricingTier,
  type PeriodPricing,
  type PricingPeriod,
  type PricingProvider,
  type PricingTable,
} from '@/agent/upstream/pricing';

/** 抓取超时（毫秒）—— 不能让后台点一下就一直卡着 */
const FETCH_TIMEOUT_MS = 15_000;

/** 单项单价的合理上界（元 / 百万 token）—— 超出即视为解析错位 */
const MAX_PLAUSIBLE_PRICE = 1000;

/**
 * 旧模型名 → 该厂商现行模型名
 *
 * 官方把旧名路由到新模型并**按新模型计费**，但定价页上只列新名 ——
 * 所以「刷新」时必须把新名的价同步到旧名。否则本项目实际使用的 `deepseek-chat`
 * 会永远停在旧价上（它恰恰是本项目唯一在用的模型）。
 *
 * 键是厂商键，值是该厂商内的「旧名 → 新名」映射。
 */
export const LEGACY_MODEL_ALIASES: Record<string, Record<string, string>> = {
  deepseek: { 'deepseek-chat': 'deepseek-flash' },
};

export interface ProviderFetchSuccess {
  ok: true;
  /** 抓取到的模型（只含该厂商官网页列出的；旧名别名由调用方合并） */
  scrapedModels: Record<string, ModelPricingTier>;
  /** 本次实际解析出的模型键，供后台展示「抓到了什么」 */
  parsedModelKeys: string[];
}

export interface ProviderFetchFailure {
  ok: false;
  /** 给后台看的人话失败原因 */
  reason: string;
  /** 校验失败的具体问题（逐条列出） */
  problems: string[];
  /** 页面原文片段（去标签后的可读文本），供人工核对或手工填写 */
  rawExcerpt: string;
}

export type ProviderFetchResult = ProviderFetchSuccess | ProviderFetchFailure;

/** 该厂商是否已注册抓取解析器（界面据此决定「刷新」按钮是否可用） */
export function hasProviderParser(providerKey: string): boolean {
  return Boolean(PROVIDER_PARSERS[providerKey]);
}

/** 已注册抓取解析器的厂商键 */
export function listParserProviderKeys(): string[] {
  return Object.keys(PROVIDER_PARSERS);
}

/** 某个解析器的产出：要么全模型可用，要么带着问题失败 */
interface ParserOutcome {
  models: Record<string, ModelPricingTier> | null;
  problems: string[];
  rawExcerpt: string;
}

/**
 * 解析器注册表：**厂商键 → 解析函数**
 *
 * 新增一家厂商支持 = 在这里加一个解析函数（并按该厂商页面结构写解析 + 校验）。
 * 不要试图写「一个通用解析器」—— 版式差异没有通用的余地。
 *
 * 📌 **TODO（欠账 10，2026-09-14 用户提出）：应当改用社区维护的价格数据集，而不是继续自写抓取。**
 *
 * 现状是「为一家页面的版式手写解析」：官方一改版就失效，每接一家还要再写一个，
 * 而社区数据集天然覆盖几百个模型、有人持续跟进调价。已核实的候选源
 * （[models.dev](https://github.com/anomalyco/models.dev) 实测可取、
 * LiteLLM 的 `model_prices_and_context_window.json`、OpenRouter `/api/v1/models`）
 * 与**两个必须先对账的坑**：
 * ① 社区数据只有一档价，**会丢掉分时定价**（实测 models.dev 的 DeepSeek 只有空闲档美元价）；
 * ② 社区数据本身也可能不准，**换源不等于更准**（实测其 `deepseek-v4-pro` 的输入输出比例与官方页对不上）。
 *
 * 接入位置很干净：**换掉本注册表即可** —— `pricingStore` / API / UI / 折算函数都不用动。
 */
const PROVIDER_PARSERS: Record<string, (html: string, providerKey: string) => ParserOutcome> = {
  deepseek: parseDeepSeekPricingHtml,
};

/**
 * 抓取并解析某个厂商的定价页
 *
 * @param provider 厂商配置（价目页面地址来自它的 `pricePageUrl`，后台可改）
 */
export async function fetchProviderPricing(provider: PricingProvider): Promise<ProviderFetchResult> {
  const parser = PROVIDER_PARSERS[provider.key];
  if (!parser) {
    return failure(
      `「${provider.displayName}」还没有注册抓取解析器`,
      [
        '各厂商定价页版式不同，必须为该厂商单独写一个解析器并注册',
        `当前已支持自动抓取的厂商：${listParserProviderKeys().join('、') || '（无）'}`,
        '在此之前，该厂商的价目请在下方手工维护',
      ],
      '',
    );
  }

  const pricePageUrl = provider.pricePageUrl.trim();
  if (!pricePageUrl) {
    return failure(`「${provider.displayName}」没有配置价目页面地址`, ['请先填写价目页面地址'], '');
  }

  let html: string;
  try {
    const response = await fetch(pricePageUrl, {
      // 有些站点对默认 UA 不友好；显式声明，抓取日志里也可追溯
      headers: { 'User-Agent': 'suhua.site-ask-pricing-refresh/1.0', Accept: 'text/html' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!response.ok) {
      return failure(`抓取目标返回 HTTP ${response.status}`, ['请确认抓取地址是否正确'], '');
    }
    html = await response.text();
  } catch (error) {
    const reason = error instanceof Error ? error.message : '未知网络错误';
    return failure(`抓取失败（${pricePageUrl}）：${reason}`, ['可能是网络不可达或超时，可稍后重试'], '');
  }

  const outcome = parser(html, provider.key);
  if (!outcome.models) {
    return failure(
      `「${provider.displayName}」定价页解析未通过校验，**已拒绝写入**`,
      outcome.problems,
      outcome.rawExcerpt,
    );
  }

  return {
    ok: true,
    scrapedModels: outcome.models,
    parsedModelKeys: Object.keys(outcome.models),
  };
}

/**
 * 把抓取结果合并进厂商配置
 *
 * 合并策略（三条，缺一不可）：
 * 1. **抓到的覆盖**：官网页列出的模型用新价
 * 2. **旧名同步**：`LEGACY_MODEL_ALIASES` 里的旧模型名复制其目标模型的价
 *    （否则唯一在用的 `deepseek-chat` 永远不更新）
 * 3. **其余保留**：官网页不列的模型（如待核实的 `deepseek-reasoner`）保持原值不动
 */
export function mergeFetchedModels(
  provider: PricingProvider,
  scrapedModels: Record<string, ModelPricingTier>,
  now: Date = new Date(),
): PricingProvider {
  const merged: Record<string, ModelPricingTier> = { ...provider.models, ...scrapedModels };

  const aliases = LEGACY_MODEL_ALIASES[provider.key] ?? {};
  for (const [alias, target] of Object.entries(aliases)) {
    const targetTier = scrapedModels[target];
    if (!targetTier) continue;
    const existingName = provider.models[alias]?.name ?? alias;
    merged[alias] = {
      ...targetTier,
      name: existingName.includes('旧名') ? existingName : `${targetTier.name}（旧名 ${alias}）`,
    };
  }

  return {
    ...provider,
    // 刚抓的就是当前价，取价日期记今天
    capturedAt: now.toISOString().slice(0, 10),
    // 地址保持站长配置的那一个，不换成 HTTP 重定向后的实际地址 ——
    // 浏览器打开配置的地址同样会跟着跳转，而站长认得的、能自己维护的是他填的那个。
    origin: 'official-fetch',
    models: merged,
  };
}

/** 把某个厂商替换回整表（其余厂商不动） */
export function replaceProvider(table: PricingTable, provider: PricingProvider): PricingTable {
  const exists = table.providers.some((item) => item.key === provider.key);
  return {
    ...table,
    providers: exists
      ? table.providers.map((item) => (item.key === provider.key ? provider : item))
      : [...table.providers, provider],
  };
}

// ============================================================
// DeepSeek 定价页解析器
// ============================================================

function parseDeepSeekPricingHtml(html: string, providerKey: string): ParserOutcome {
  const tableHtml = extractFirstTable(html);
  if (!tableHtml) {
    return {
      models: null,
      problems: ['页面里没有找到定价表格（原先是页面里唯一的 <table>）', '页面结构可能已改版'],
      rawExcerpt: '',
    };
  }

  const rows = parseRows(tableHtml);
  const rawExcerpt = rowsToText(rows);

  // 表头行首格恰好是「模型」（注意别匹配到「模型版本」那一行）
  const headerRow = rows.find((row) => (row[0] ?? '').trim() === '模型');
  if (!headerRow) {
    return { models: null, problems: ['未找到模型表头行（首格原先恰好是「模型」）'], rawExcerpt };
  }

  // 表头首格是「模型」，其后每格是一个模型代号（可能带脚注序号，如 `deepseek-flash (1)`）
  const modelKeys = headerRow.slice(1).map(stripFootnote).filter(Boolean);
  if (modelKeys.length === 0) {
    return {
      models: null,
      problems: ['表头里没有解析出任何模型列（应形如「模型 | deepseek-flash (1) | deepseek-v4-pro (2)」）'],
      rawExcerpt,
    };
  }

  const parsed = parsePriceRows(rows, modelKeys);
  const problems = validateParsedPrices(parsed, modelKeys, providerKey);
  if (problems.length > 0) return { models: null, problems, rawExcerpt };

  const knownModels = DEFAULT_PROVIDER_MODELS[providerKey] ?? {};
  const models: Record<string, ModelPricingTier> = {};
  for (const key of modelKeys) {
    const entry = parsed.get(key);
    if (!entry) continue;
    models[key] = {
      // 定价页没有中文展示名，沿用代码内置表里的名字；没有就用代号
      name: knownModels[key]?.name ?? key,
      offPeak: entry.offPeak as PeriodPricing,
      peak: entry.peak as PeriodPricing,
    };
  }

  return { models, problems: [], rawExcerpt };
}

// ============================================================
// HTML 解析（DeepSeek 版式）
// ============================================================

/** 取出页面里第一个 `<table>` 的内容（该定价页只有这一个表） */
function extractFirstTable(html: string): string | null {
  const start = html.indexOf('<table');
  if (start === -1) return null;
  const end = html.indexOf('</table>', start);
  if (end === -1) return null;
  return html.slice(start, end);
}

/** 把表格解析成「行 → 单元格纯文本」 */
function parseRows(tableHtml: string): string[][] {
  const rows: string[][] = [];
  for (const rowMatch of tableHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)) {
      cells.push(toPlainText(cellMatch[1]));
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

/** 累加器：每个模型的两时段三单价 */
type PriceAccumulator = { offPeak: Partial<PeriodPricing>; peak: Partial<PeriodPricing> };

const PRICE_FIELDS: readonly (keyof PeriodPricing)[] = [
  'cachedPricePerMillion',
  'inputPricePerMillion',
  'outputPricePerMillion',
];

const PRICE_FIELD_LABELS: Record<keyof PeriodPricing, string> = {
  cachedPricePerMillion: '缓存命中',
  inputPricePerMillion: '缓存未命中输入',
  outputPricePerMillion: '输出',
};

/**
 * 解析价格行
 *
 * ⚠️ **不能按「格数」判断行类型**：带 `rowspan` 的单元格（如首行的 `价格 (3)`）只在跨行区间的
 * 第一行出现，会让该行多出一格，格数判断随即错位。第一版就是这么踩的 ——
 * 首行 5 格而不是 4 格，`缓存命中` 整个字段没解析出来（被严格校验拦下了，没写库）。
 *
 * 改为**按「时段」单元格的位置**定位：
 * - 价格格 = 时段之后，且数量必须**恰好等于模型列数**（否则这一行不是价格行）
 * - 类别标签 = 时段**前一格**；若前一格不是类别标签（或不存在），说明这是 rowspan 续行，沿用上一个类别
 */
function parsePriceRows(rows: string[][], modelKeys: string[]): Map<string, PriceAccumulator> {
  const result = new Map<string, PriceAccumulator>();
  for (const key of modelKeys) result.set(key, { offPeak: {}, peak: {} });

  let currentField: keyof PeriodPricing | null = null;

  for (const cells of rows) {
    const periodIndex = cells.findIndex(
      (cell) => cell.includes('空闲时段') || cell.includes('高峰时段'),
    );
    if (periodIndex === -1) continue;

    const priceStartIndex = periodIndex + 1;
    // 段后必须正好是「模型列数」个价格格，否则这一行不是价格行
    if (cells.length - priceStartIndex !== modelKeys.length) continue;

    const maybeLabel = periodIndex >= 1 ? cells[periodIndex - 1] : undefined;
    const field = maybeLabel ? resolvePriceField(maybeLabel) : null;
    if (field) currentField = field;
    if (!currentField) continue;

    assignPrices(result, modelKeys, currentField, cells, priceStartIndex, cells[periodIndex]);
  }

  return result;
}

/** 把类别标签映射到单价字段 */
function resolvePriceField(label: string | undefined): keyof PeriodPricing | null {
  if (!label) return null;
  // 先判「未命中」：「缓存未命中」与「缓存命中」是互斥的两种口径，顺序写反会归错桶
  if (label.includes('未命中')) return 'inputPricePerMillion';
  if (label.includes('命中')) return 'cachedPricePerMillion';
  if (label.includes('输出')) return 'outputPricePerMillion';
  return null;
}

/** 把一行里各模型的单价写进累加器 */
function assignPrices(
  result: Map<string, PriceAccumulator>,
  modelKeys: string[],
  field: keyof PeriodPricing,
  cells: string[],
  priceStartIndex: number,
  periodLabel: string,
): void {
  const period: PricingPeriod = periodLabel.includes('高峰') ? 'peak' : 'offPeak';
  modelKeys.forEach((key, columnIndex) => {
    const accumulator = result.get(key);
    if (!accumulator) return;
    accumulator[period][field] = parsePrice(cells[priceStartIndex + columnIndex]);
  });
}

/** 从「0.02元」这样的文本里取出数值 */
function parsePrice(text: string | undefined): number {
  if (!text) return Number.NaN;
  const match = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : Number.NaN;
}

/**
 * 严格校验：任何一条不满足就整体拒绝
 *
 * 校验分四层：① 六项价格是否都解析出数字；② 数值是否在合理区间；
 * ③ 语义是否自洽（命中价不得高于未命中价、高峰不得低于空闲）；
 * ④ 是否还认得任何一个该厂商的代码内置模型键（不认得说明页面改版了）。
 */
function validateParsedPrices(
  parsed: Map<string, PriceAccumulator>,
  modelKeys: string[],
  providerKey: string,
): string[] {
  const problems: string[] = [];
  const periods: readonly PricingPeriod[] = ['offPeak', 'peak'];

  for (const key of modelKeys) {
    const entry = parsed.get(key);
    if (!entry) {
      problems.push(`模型 ${key}：没有任何价格数据`);
      continue;
    }

    for (const period of periods) {
      const periodLabel = period === 'peak' ? '高峰' : '空闲';
      for (const field of PRICE_FIELDS) {
        const label = `${key} / ${periodLabel} / ${PRICE_FIELD_LABELS[field]}`;
        const value = entry[period][field];
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          problems.push(`${label}：未解析出数字`);
        } else if (value <= 0 || value > MAX_PLAUSIBLE_PRICE) {
          problems.push(`${label}：${value} 超出合理区间 (0, ${MAX_PLAUSIBLE_PRICE}]`);
        }
      }
    }

    for (const period of periods) {
      const { cachedPricePerMillion, inputPricePerMillion } = entry[period];
      if (
        typeof cachedPricePerMillion === 'number' &&
        typeof inputPricePerMillion === 'number' &&
        cachedPricePerMillion > inputPricePerMillion
      ) {
        problems.push(
          `${key} / ${period === 'peak' ? '高峰' : '空闲'}：缓存命中价 (${cachedPricePerMillion}) 高于未命中价 (${inputPricePerMillion})，明显异常`,
        );
      }
    }

    for (const field of PRICE_FIELDS) {
      const offPeakValue = entry.offPeak[field];
      const peakValue = entry.peak[field];
      if (
        typeof offPeakValue === 'number' &&
        typeof peakValue === 'number' &&
        peakValue < offPeakValue
      ) {
        problems.push(
          `${key} / ${PRICE_FIELD_LABELS[field]}：高峰价 (${peakValue}) 低于空闲价 (${offPeakValue})，与官方口径矛盾`,
        );
      }
    }
  }

  const knownKeys = Object.keys(DEFAULT_PROVIDER_MODELS[providerKey] ?? {});
  if (!modelKeys.some((key) => knownKeys.includes(key))) {
    problems.push(
      `解析出的模型键（${modelKeys.join('、')}）与该厂商的代码内置表（${knownKeys.join('、') || '（空）'}）无一匹配，页面结构可能已改版`,
    );
  }

  return problems;
}

/** 去掉脚注序号：`deepseek-flash (1)` → `deepseek-flash` */
function stripFootnote(text: string): string {
  return text.replace(/[（(]\s*\d+\s*[)）]\s*$/, '').trim();
}

/** 单元格去标签 + 解码实体 + 压空白 */
function toPlainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 只处理文档里实际会出现的几种实体（HTML 片段很小，不引第三方解析器） */
function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 把表格转成可读文本，失败时交给后台人工核对 */
function rowsToText(rows: string[][]): string {
  return rows.map((cells) => cells.join(' | ')).join('\n');
}

function failure(reason: string, problems: string[], rawExcerpt: string): ProviderFetchFailure {
  return { ok: false, reason, problems, rawExcerpt };
}
