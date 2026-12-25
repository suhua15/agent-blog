/**
 * 划词问答大模型公开基准参考单价与费用折算模块
 *
 * 【设计说明】
 * 1. 国际主流大模型官方接口在流式响应中仅返回权威 Token 数，不返回金额。
 *    这里的费用为「参考折算成本」（单位：微元 costCnyMicro，1/1_000_000 元）。
 * 2. ⚠️ **本表是硬编码快照，不是实时价格 —— 官方会调价。**
 *    每份价目各带取价日期与来源，过期判定用 `getPricingFreshness()`。
 * 3. ⚠️ **价格按时段分档**：官方定价页是「空闲时段 / 高峰时段」两列，本表**照原样保留两列**。
 * 4. ⚠️ **按厂商（provider）分组，而不是一张平铺的模型表**：
 *    抓取地址、页面结构、取价日期都是**按厂商**的 —— DeepSeek 与通义千问的定价页结构毫无共同点，
 *    不可能共用一份解析器；把它们的模型混在一张平表里，等于让「一个 URL 管所有厂商」，
 *    既表达不了「这家今天抓的、那家上个月手工填的」，也没法只刷新其中一家。
 *
 * 【将来做成后台可配时】
 * 要替换的就是 `PROVIDER_PRESETS` + `DEFAULT_PROVIDER_MODELS` 这两个数据源，折算函数不必动。
 */

/**
 * 计费时段
 * - `peak`    高峰时段
 * - `offPeak` 空闲时段
 */
export type PricingPeriod = 'peak' | 'offPeak';

/** 一个时段下的三项单价（元 / 百万 token） */
export interface PeriodPricing {
  /** 缓存**未命中**的输入价 */
  inputPricePerMillion: number;
  /** 输出价 */
  outputPricePerMillion: number;
  /** 缓存**命中**价（官方远低于未命中价，DeepSeek 为 1/50） */
  cachedPricePerMillion: number;
}

/** 一个模型的完整单价：**两个时段各一组**，与官方定价页的两列一一对应 */
export interface ModelPricingTier {
  /** 模型展示名称 */
  name: string;
  /** 空闲时段价（官方定价页左列） */
  offPeak: PeriodPricing;
  /**
   * 高峰时段价（官方定价页右列）
   *
   * ⚠️ **只有 DeepSeek 有分时定价。** 不分时段的厂商（OpenAI / 通义千问）把这一项写成与
   * `offPeak` 相同即可 —— **显式重复一次，好过让读者去猜这个模型到底有没有高峰价**。
   */
  peak: PeriodPricing;
}

/** 价目表的来源 */
export type PricingOrigin =
  /** 代码内置基准价（配置缺失 / 损坏时的兜底） */
  | 'code-default'
  /** 从该厂商的定价页抓取 */
  | 'official-fetch'
  /** 后台手工维护 */
  | 'manual';

/**
 * 一个厂商的价目
 *
 * 抓取相关的三个字段都是**厂商级**的，因为「去哪抓、能不能抓、什么时候抓的」天然按厂商区分。
 */
export interface PricingProvider {
  /** 厂商标识（稳定键，如 `deepseek`），模型归属靠它分组 */
  key: string;
  /** 厂商展示名（如 `DeepSeek`） */
  displayName: string;
  /**
   * 该厂商的**价目页面地址**
   *
   * 一个输入框承担两件事，因为它们本来就是同一个地址：
   * - 已注册解析器的厂商：这就是「刷新本厂商」的抓取目标
   *   （**必须是该解析器认得的页面结构**，否则抓取会被校验拒绝）
   * - 所有厂商：这就是厂商头上「核对入口」链接打开的页面（人工比对价格用）
   *
   * 留空表示还没记下价目页地址：不能自动抓取，也没有核对入口。
   */
  pricePageUrl: string;
  /**
   * 本厂商价目的取价日期（yyyy-mm-dd）
   *
   * ⚠️ 按厂商记：这家今天抓的、那家可能上个月手工填的，用同一个日期是在说谎。
   */
  capturedAt: string;
  /** 本厂商价目的来源 */
  origin: PricingOrigin;
  /** 该厂商下的模型：模型代号 → 单价 */
  models: Record<string, ModelPricingTier>;
}

/** 整份价目表：厂商列表 + 全局复核策略 */
export interface PricingTable {
  /** 建议复核周期（天）—— 全局策略，各厂商共用 */
  reviewIntervalDays: number;
  /** 各厂商价目 */
  providers: PricingProvider[];
}

/** 厂商预置元信息（代码内置基准） */
export interface ProviderPreset {
  key: string;
  displayName: string;
  /**
   * 默认价目页面地址
   *
   * ⚠️ 有地址**不等于**能自动抓取 —— 能不能抓取决于 `PROVIDER_PARSERS` 里有没有注册解析器，
   * 界面按真实注册表（接口返回的 `parserProviderKeys`）禁用按钮并说明原因。
   */
  pricePageUrl: string;
}

/**
 * 厂商预置
 *
 * ⚠️ 这里的地址只是**价目页地址**（自动抓取的目标 / 人工核对入口），
 * 有地址**不代表**能自动抓取：能不能抓由 `pricingFetch.ts` 的 `PROVIDER_PARSERS` 决定。
 * 定价页结构因厂商而异（DeepSeek 是 `<table>` 里的「时段 × 模型」两列矩阵，
 * 通义千问 / OpenAI 是完全不同的版式），每接一家都要单独写解析器 ——
 * 所以界面上**如实说明**「该厂商尚未注册抓取解析器」，而不是让按钮看起来能用。
 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    key: 'deepseek',
    displayName: 'DeepSeek',
    // ⚠️ 必须用**中文页** —— 只有它以「元」计价，英文页是美元（抓错会整体差一个汇率）
    pricePageUrl: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
  },
  {
    key: 'qwen',
    displayName: '阿里云百炼（通义千问）',
    // 官方价目页（暂无解析器，只作核对入口）
    pricePageUrl: 'https://help.aliyun.com/zh/model-studio/models',
  },
  {
    key: 'openai',
    displayName: 'OpenAI',
    // 官方价目页（暂无解析器，只作核对入口；该页以美元计价，手工填入前需换算）
    pricePageUrl: 'https://openai.com/api/pricing/',
  },
];

/** 默认复核周期（天） */
export const DEFAULT_REVIEW_INTERVAL_DAYS = 90;

/** 各厂商的代码内置基准价（元 / 百万 token，**空闲时段**） */
export const DEFAULT_PROVIDER_MODELS: Record<string, Record<string, ModelPricingTier>> = {
  deepseek: {
    'deepseek-flash': {
      name: 'DeepSeek-V4.1-Flash',
      offPeak: { inputPricePerMillion: 1, outputPricePerMillion: 4, cachedPricePerMillion: 0.02 },
      peak: { inputPricePerMillion: 2, outputPricePerMillion: 8, cachedPricePerMillion: 0.04 },
    },
    'deepseek-v4-pro': {
      name: 'DeepSeek-V4-Pro',
      offPeak: { inputPricePerMillion: 4.5, outputPricePerMillion: 13.5, cachedPricePerMillion: 0.15 },
      peak: { inputPricePerMillion: 9, outputPricePerMillion: 27, cachedPricePerMillion: 0.3 },
    },
    // 旧模型名兼容：官方把 `deepseek-chat` 路由到 Flash 并按 Flash 价计费
    'deepseek-chat': {
      name: 'DeepSeek-V4.1-Flash（旧名 deepseek-chat）',
      offPeak: { inputPricePerMillion: 1, outputPricePerMillion: 4, cachedPricePerMillion: 0.02 },
      peak: { inputPricePerMillion: 2, outputPricePerMillion: 8, cachedPricePerMillion: 0.04 },
    },
    // ⚠️ 待核实：官方现行模型列表里已无 `deepseek-reasoner`，没有官方对应关系。
    //    此处暂按 Pro 档折算；若实测价目不符，请按官方页更新**或直接删掉这个模型**。
    'deepseek-reasoner': {
      name: 'DeepSeek-V4-Pro（旧名 deepseek-reasoner，映射待核实）',
      offPeak: { inputPricePerMillion: 4.5, outputPricePerMillion: 13.5, cachedPricePerMillion: 0.15 },
      peak: { inputPricePerMillion: 9, outputPricePerMillion: 27, cachedPricePerMillion: 0.3 },
    },
  },

  // ⚠️ 以下两家为历史值，**未按最新官方价目复核**（本项目当前只用 DeepSeek）。
  //    它们没有分时定价，所以 peak 与 offPeak 同价（显式写两遍，不是遗漏）。
  qwen: {
    'qwen-plus': {
      name: 'Qwen-Plus',
      offPeak: { inputPricePerMillion: 0.8, outputPricePerMillion: 2.0, cachedPricePerMillion: 0.2 },
      peak: { inputPricePerMillion: 0.8, outputPricePerMillion: 2.0, cachedPricePerMillion: 0.2 },
    },
    'qwen-turbo': {
      name: 'Qwen-Turbo',
      offPeak: { inputPricePerMillion: 0.3, outputPricePerMillion: 0.6, cachedPricePerMillion: 0.05 },
      peak: { inputPricePerMillion: 0.3, outputPricePerMillion: 0.6, cachedPricePerMillion: 0.05 },
    },
    'qwen-max': {
      name: 'Qwen-Max',
      offPeak: { inputPricePerMillion: 16.0, outputPricePerMillion: 40.0, cachedPricePerMillion: 4.0 },
      peak: { inputPricePerMillion: 16.0, outputPricePerMillion: 40.0, cachedPricePerMillion: 4.0 },
    },
  },
  openai: {
    'gpt-4o-mini': {
      name: 'GPT-4o mini',
      offPeak: { inputPricePerMillion: 1.1, outputPricePerMillion: 4.4, cachedPricePerMillion: 0.55 },
      peak: { inputPricePerMillion: 1.1, outputPricePerMillion: 4.4, cachedPricePerMillion: 0.55 },
    },
    'gpt-4o': {
      name: 'GPT-4o',
      offPeak: { inputPricePerMillion: 18.0, outputPricePerMillion: 72.0, cachedPricePerMillion: 9.0 },
      peak: { inputPricePerMillion: 18.0, outputPricePerMillion: 72.0, cachedPricePerMillion: 9.0 },
    },
  },
};

/** 代码内置的基准价目表 */
export const DEFAULT_PRICING_TABLE: PricingTable = {
  reviewIntervalDays: DEFAULT_REVIEW_INTERVAL_DAYS,
  providers: PROVIDER_PRESETS.map((preset) => ({
    key: preset.key,
    displayName: preset.displayName,
    pricePageUrl: preset.pricePageUrl,
    capturedAt: '2026-09-14',
    origin: 'code-default' as PricingOrigin,
    models: DEFAULT_PROVIDER_MODELS[preset.key] ?? {},
  })),
};

/**
 * 把分厂商结构摊平成「模型代号 → 单价」
 *
 * 折算时只需要摊平后的索引；模型代号在整表内唯一，跨厂商不会撞名。
 */
export function flattenPricingTiers(table: PricingTable): Record<string, ModelPricingTier> {
  const flat: Record<string, ModelPricingTier> = {};
  for (const provider of table.providers) {
    for (const [modelKey, tier] of Object.entries(provider.models)) {
      flat[modelKey] = tier;
    }
  }
  return flat;
}

/** 按厂商键取该厂商，找不到返回 null */
export function findProvider(table: PricingTable, providerKey: string): PricingProvider | null {
  return table.providers.find((provider) => provider.key === providerKey) ?? null;
}

/**
 * 判断某个时刻落在哪个计费时段
 *
 * 官方口径（**UTC**）：**周一至周五** 的 01:00-04:00 与 06:00-10:00 为高峰，其余为空闲。
 * 换成北京时间即：工作日 09:00-12:00 与 14:00-18:00。
 *
 * ⚠️ 必须用 UTC 判定 —— 官方给的是 UTC 时段，用本地时区判断会在非 UTC+0 的机器上算错。
 *
 * ⚠️ **不分时段的厂商也走这个函数**：它们的 `peak` 与 `offPeak` 同价，
 * 选哪一列结果都一样，不必为它们特判。
 */
export function resolvePricingPeriod(at: Date): PricingPeriod {
  const dayOfWeek = at.getUTCDay(); // 0 = 周日, 6 = 周六
  if (dayOfWeek === 0 || dayOfWeek === 6) return 'offPeak'; // 周末全天空闲
  const hour = at.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10) ? 'peak' : 'offPeak';
}

/** 价目表新鲜度（按厂商） */
export interface PricingFreshness {
  /** 该厂商展示名 */
  displayName: string;
  /** 该厂商取价日期 */
  capturedAt: string;
  /** 距取价已过天数 */
  ageDays: number;
  /** 是否已超过建议复核周期（true 表示估算偏差可能已较大） */
  isStale: boolean;
  /** 人工核对入口（该厂商的价目页面地址） */
  pricePageUrl: string;
}

/** 计算单个厂商的价目新鲜度 */
export function getProviderFreshness(
  provider: PricingProvider,
  reviewIntervalDays: number,
  now: Date = new Date(),
): PricingFreshness {
  const captured = new Date(`${provider.capturedAt}T00:00:00Z`);
  const ageDays = Number.isFinite(captured.getTime())
    ? Math.floor((now.getTime() - captured.getTime()) / 86_400_000)
    : Number.POSITIVE_INFINITY;
  return {
    displayName: provider.displayName,
    capturedAt: provider.capturedAt,
    ageDays,
    isStale: ageDays > reviewIntervalDays,
    pricePageUrl: provider.pricePageUrl,
  };
}

/**
 * 表级新鲜度：取**最旧**的那家（最坏情况）
 *
 * 用途：费用面板只有一个位置提示「基准价是否可能已过期」，
 * 取最旧的一家才不会因为某家刚更新就掩盖另一家已经过期几个月。
 */
export function getPricingFreshness(
  table: PricingTable = DEFAULT_PRICING_TABLE,
  now: Date = new Date(),
): PricingFreshness {
  if (table.providers.length === 0) {
    return {
      displayName: '—',
      capturedAt: '—',
      ageDays: Number.POSITIVE_INFINITY,
      isStale: true,
      pricePageUrl: '',
    };
  }

  let oldest = getProviderFreshness(table.providers[0], table.reviewIntervalDays, now);
  for (const provider of table.providers.slice(1)) {
    const candidate = getProviderFreshness(provider, table.reviewIntervalDays, now);
    if (candidate.ageDays > oldest.ageDays) oldest = candidate;
  }
  return oldest;
}

// ============================================================
// 结构校验（同构，纯函数）
// ============================================================

/** 取出数值型字段的合法取值（非有限数或负数一律视为非法） */
function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

const PRICING_ORIGINS: readonly PricingOrigin[] = ['code-default', 'official-fetch', 'manual'];

const PERIOD_FIELDS: readonly (keyof PeriodPricing)[] = [
  'inputPricePerMillion',
  'outputPricePerMillion',
  'cachedPricePerMillion',
];

export type ParsePricingTableResult =
  | { ok: true; table: PricingTable }
  | { ok: false; problems: string[] };

/**
 * 价目表结构校验（**同构**，纯函数）
 *
 * 两侧共用：
 * - 服务端 `pricingStore` 读 `Setting` 配置时校验（配置可能是手改的 / 旧版本残留）
 * - 客户端 hook 校验只读接口的返回值（网络返回一律当作不可信）
 *
 * ⚠️ 校验的是**形状**，不是价格是否合理 —— 价格合理性由抓取侧校验
 * （手工保存允许站长填任意非负数，那是他的判断）。
 *
 * ⚠️ **缺失的字段取默认值，不报错**：配置结构的演进（加字段）不该让已存在的配置整体失效，
 * 否则每次加字段，站长刚刷新过的价目表就会被打回代码基准价，看起来像「我的操作白做了」。
 * 只有「写了但不合法」才拒绝。
 */
export function parseAndValidatePricingTable(value: unknown): ParsePricingTableResult {
  const problems: string[] = [];

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, problems: ['价目表必须是一个对象'] };
  }
  const raw = value as Record<string, unknown>;

  const reviewIntervalDays = isNonNegativeFinite(raw.reviewIntervalDays)
    ? raw.reviewIntervalDays
    : DEFAULT_REVIEW_INTERVAL_DAYS;

  // === 兼容旧版「平铺模型表」结构 ===
  // 早期版本是 { capturedAt, fetchUrl, sourceUrl, origin, tiers: {模型: 档位} } 的平铺形状，
  // 没有 providers 分组。这里就地迁移成分厂商结构，而不是判它不合法 ——
  // 站长已经保存过的配置不该因为代码换了形状就失效。
  const rawProviders = Array.isArray(raw.providers)
    ? raw.providers
    : migrateLegacyFlatTable(raw, problems);

  if (!rawProviders) {
    problems.push('providers 必须是数组（或提供旧版 tiers 字段以便迁移）');
    return { ok: false, problems };
  }

  const providers: PricingProvider[] = [];
  const seenProviderKeys = new Set<string>();

  for (const providerValue of rawProviders) {
    const parsedProvider = parseAndValidateProvider(providerValue, problems);
    if (!parsedProvider) continue;
    if (seenProviderKeys.has(parsedProvider.key)) {
      problems.push(`厂商键重复：${parsedProvider.key}`);
      continue;
    }
    seenProviderKeys.add(parsedProvider.key);
    providers.push(parsedProvider);
  }

  if (problems.length > 0) return { ok: false, problems };

  return { ok: true, table: { reviewIntervalDays, providers } };
}

/** 校验单个厂商块，返回 null 表示不合法（问题已写进 problems） */
function parseAndValidateProvider(
  value: unknown,
  problems: string[],
): PricingProvider | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push('厂商块必须是对象');
    return null;
  }
  const raw = value as Record<string, unknown>;

  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key) {
    problems.push('厂商块缺少 key');
    return null;
  }

  const preset = PROVIDER_PRESETS.find((item) => item.key === key);
  const displayName =
    (typeof raw.displayName === 'string' && raw.displayName.trim()) ||
    preset?.displayName ||
    key;

  // 字段「缺失」取预置地址，「写了但为空」就是真的留空 —— 两者必须区分，
  // 否则站长一旦清空地址，下次读配置时又会被预置地址顶回来，看起来像「清不掉」。
  const hasExplicitUrl =
    typeof raw.pricePageUrl === 'string' ||
    typeof raw.fetchUrl === 'string' ||
    typeof raw.sourceUrl === 'string';
  const pricePageUrl = hasExplicitUrl
    ? firstNonEmptyString(raw.pricePageUrl, raw.fetchUrl, raw.sourceUrl)
    : (preset?.pricePageUrl ?? '');
  if (pricePageUrl && !/^https?:\/\//i.test(pricePageUrl)) {
    problems.push(`厂商 ${key}：价目页面地址必须是 http(s) 开头的链接（留空表示暂不记录）`);
  }

  const capturedAt =
    typeof raw.capturedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.capturedAt)
      ? raw.capturedAt
      : '1970-01-01';

  const origin = PRICING_ORIGINS.includes(raw.origin as PricingOrigin)
    ? (raw.origin as PricingOrigin)
    : 'manual';

  if (!raw.models || typeof raw.models !== 'object' || Array.isArray(raw.models)) {
    problems.push(`厂商 ${key}：models 必须是「模型代号 → 档位」的对象`);
    return null;
  }

  const models: Record<string, ModelPricingTier> = {};
  for (const [modelKey, tierValue] of Object.entries(raw.models as Record<string, unknown>)) {
    const problem = validateTier(key, modelKey, tierValue);
    if (problem) {
      problems.push(problem);
      continue;
    }
    models[modelKey] = tierValue as ModelPricingTier;
  }

  return { key, displayName, pricePageUrl, capturedAt, origin, models };
}

/**
 * 取第一个非空字符串（用于兼容历史上拆成两个字段的地址）
 *
 * 早期版本把地址拆成 `fetchUrl`（抓取目标）与 `sourceUrl`（人工核对入口）两个输入框，
 * 现在合并成一个 `pricePageUrl`。读配置时按「新字段 → 旧字段」顺序回退，
 * 避免站长已保存的地址因为字段合并而丢失、整份价目表被打回代码基准价。
 */
function firstNonEmptyString(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

/**
 * 旧版平铺结构 → 分厂商结构的迁移
 *
 * 归属靠**模型代号前缀**推断（`deepseek-*` → deepseek，`qwen-*` → qwen，`gpt-*` → openai）。
 * 推断不出来的模型挂到 `other` 厂商下，宁可让它显示在一个陌生分组里，也不要丢数据。
 */
function migrateLegacyFlatTable(
  raw: Record<string, unknown>,
  problems: string[],
): unknown[] | null {
  const legacyTiers = raw.tiers;
  if (!legacyTiers || typeof legacyTiers !== 'object' || Array.isArray(legacyTiers)) {
    return null;
  }

  console.log('[Ask Pricing] 检测到旧版平铺价目表配置，正在迁移为分厂商结构');
  void problems;

  const grouped: Record<string, Record<string, unknown>> = {};
  for (const [modelKey, tierValue] of Object.entries(legacyTiers as Record<string, unknown>)) {
    const providerKey = inferProviderKey(modelKey);
    (grouped[providerKey] ??= {})[modelKey] = tierValue;
  }

  return Object.entries(grouped).map(([providerKey, models]) => {
    const preset = PROVIDER_PRESETS.find((item) => item.key === providerKey);
    return {
      key: providerKey,
      displayName: preset?.displayName ?? providerKey,
      // ⚠️ 旧版的地址是**全局一份**（当年只维护 DeepSeek），所以只把它还给 deepseek；
      //    其余厂商一律用各自的预置地址 —— 否则会把 DeepSeek 的页面安到通义千问头上
      //    （界面上真的出现过这种错链：百炼的「核对入口」指向 DeepSeek 定价页）。
      pricePageUrl:
        (providerKey === 'deepseek'
          ? firstNonEmptyString(raw.pricePageUrl, raw.fetchUrl, raw.sourceUrl)
          : '') || preset?.pricePageUrl || '',
      capturedAt: typeof raw.capturedAt === 'string' ? raw.capturedAt : '1970-01-01',
      origin: raw.origin,
      models,
    };
  });
}

/** 按模型代号前缀推断厂商 */
function inferProviderKey(modelKey: string): string {
  const lower = modelKey.toLowerCase();
  if (lower.startsWith('deepseek')) return 'deepseek';
  if (lower.startsWith('qwen')) return 'qwen';
  if (lower.startsWith('gpt') || lower.startsWith('o1') || lower.startsWith('o3')) return 'openai';
  return 'other';
}

/** 校验单个模型档位，返回问题描述（通过则返回 null） */
function validateTier(providerKey: string, modelKey: string, value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `${providerKey} / ${modelKey}：档位必须是对象`;
  }
  const tier = value as Record<string, unknown>;

  if (typeof tier.name !== 'string' || !tier.name.trim()) {
    return `${providerKey} / ${modelKey}：缺少展示名 name`;
  }

  for (const periodKey of ['offPeak', 'peak'] as const) {
    const periodValue = tier[periodKey];
    if (!periodValue || typeof periodValue !== 'object' || Array.isArray(periodValue)) {
      return `${providerKey} / ${modelKey}：缺少 ${periodKey} 时段价`;
    }
    const period = periodValue as Record<string, unknown>;
    for (const field of PERIOD_FIELDS) {
      if (!isNonNegativeFinite(period[field])) {
        return `${providerKey} / ${modelKey} / ${periodKey} / ${field}：必须是非负有限数字`;
      }
    }
  }

  return null;
}

/**
 * 根据模型代号与实际消耗的 Token 数计算参考微元成本
 *
 * @param model 模型标识（如 "deepseek-chat"）
 * @param inputTokens 输入 Token 数量
 * @param outputTokens 输出 Token 数量
 * @param cachedTokens 缓存命中 Token 数量
 * @param at **这次请求发生的时间** —— 决定取高峰还是空闲那一列价。
 *           缺省为当前时刻；⚠️ 落库场景必须传真实请求时间，用「现在」重算历史会造成时段错配。
 * @param table 价目表。缺省用代码内置基准价；**服务端应从 `pricingStore` 读数据库配置传入**，
 *              客户端应从只读接口取。不传会导致「用一套价显示、另一套价落库」。
 * @returns costCnyMicro 微元整数（1元 = 1,000,000 微元）；模型未知则为 null；period 为实际采用的时段
 */
export function calculateModelCostMicro(
  model?: string | null,
  inputTokens?: number | null,
  outputTokens?: number | null,
  cachedTokens?: number | null,
  at: Date = new Date(),
  table: PricingTable = DEFAULT_PRICING_TABLE,
): { costCnyMicro: number | null; isKnown: boolean; period: PricingPeriod } {
  const inTokens = Math.max(0, inputTokens || 0);
  const outTokens = Math.max(0, outputTokens || 0);
  const hitTokens = Math.max(0, cachedTokens || 0);
  const period = resolvePricingPeriod(at);

  // 若完全没有 Token 产生，花费为 0（此时不关心模型是否已知）
  if (inTokens === 0 && outTokens === 0) {
    return { costCnyMicro: 0, isKnown: true, period };
  }

  if (!model) {
    return { costCnyMicro: null, isKnown: false, period };
  }

  const cleanModel = model.toLowerCase().trim();

  // 取**最长匹配**而不是首个匹配：模型串可能同时命中多个键
  //（例如第三方网关把 `deepseek-chat` 与 `qwen-plus` 都写进名字），最长键最具体。
  let matchedTier: ModelPricingTier | null = null;
  let matchedKeyLength = -1;
  for (const provider of table.providers) {
    for (const [modelKey, tier] of Object.entries(provider.models)) {
      const lowerKey = modelKey.toLowerCase();
      if (cleanModel.includes(lowerKey) && lowerKey.length > matchedKeyLength) {
        matchedTier = tier;
        matchedKeyLength = lowerKey.length;
      }
    }
  }

  if (!matchedTier) {
    return { costCnyMicro: null, isKnown: false, period };
  }

  // 选列：不同厂商可能只有其中一列（不分时段的厂商两列同价）
  const pricing = period === 'peak' ? matchedTier.peak : matchedTier.offPeak;

  // 实际非命中输入 tokens（命中部分按命中价计，不按输入价）
  const nonCachedInTokens = Math.max(0, inTokens - hitTokens);

  const costMicro = Math.round(
    nonCachedInTokens * pricing.inputPricePerMillion +
      hitTokens * pricing.cachedPricePerMillion +
      outTokens * pricing.outputPricePerMillion,
  );

  return { costCnyMicro: costMicro, isKnown: true, period };
}
