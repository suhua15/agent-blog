/**
 * 免费额度**新口径**的缺省配置（周期账 / 会话预算 / 输出上下限 / 周期长度）：缺省值在这里、读取在 `budgetSettings.ts`。
 * 口径的唯一出处是 `docs/topics/划词问答agent/免费路径/01-额度与预算模型.md` §1。
 * ⚠️ 本文件严禁 import 服务端依赖 —— 客户端组件也要 import 它取常量（同构约束，见 `inputLimits.ts`）。
 */

/**
 * 单个回复的**产品上限**（思考 + 回答共用这一份 —— 上游 `max_tokens` 同时约束两者，见 `01` §9.5）。
 * 它是**产品取值**、不是从模型能力推的，也不是目标（模型自己决定写多长）；改它走后台（`ask.answerMaxOutputTokens`）。
 * ⚠️ 折成汉字只能给个量级（上游 tokenizer 对中文比本仓系数更省）；真实分布靠 `finish_reason: length` 校准。
 */
export const ANSWER_MAX_OUTPUT_TOKENS = 8_192;

/**
 * 输出地板：低于它宁可明确拒绝，也不要生成半句话（"答一半被截断"比拒绝更糟）。
 * 它只在**额度将尽**时起作用 —— 上限一路收窄到它，再往下这一轮就不值得开。
 * 它同时是后台「输出上限」的**下界校验线**（顶低于它 ⇒ 谁都问不了，见 `budgetSettings.ts`）。
 */
export const MIN_USABLE_OUTPUT_TOKENS = 128;

/** 上下文压缩（阶段一：工具结果裁剪）的可调项；标记长度是代码常量，校验在 `budgetSettings.ts` */
export interface CompactionConfig {
  /** 总开关：关掉即停写新的裁剪行（已写入的保留） */
  autoEnabled: boolean;
  /** 触发水位：上下文估算 ≥ 会话预算 × 它 才裁剪（0.1–0.95） */
  triggerRatio: number;
  /** 保留的头部字符数 */
  toolResultHeadChars: number;
  /** 尾部预算（含中段标记长度；实际尾部 = 它 − 标记长度） */
  toolResultTailChars: number;
  /** 摘要总开关：关掉后只裁剪 */
  summaryEnabled: boolean;
  /** 手动 `/compact` 开关 */
  manualEnabled: boolean;
  /** 摘要的**正文**上限；请求时另加 4,096 思考 headroom（见 `events/summaryCompaction.ts`） */
  summaryMaxTokens: number;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  autoEnabled: true,
  triggerRatio: 0.65,
  toolResultHeadChars: 700,
  toolResultTailChars: 300,
  summaryEnabled: true,
  manualEnabled: true,
  summaryMaxTokens: 2_048,
};

/** 周期长度：`week` = ISO 周（周一起算），`month` = 自然月。只决定账本怎么分组，不影响单价 */
export type PeriodLength = 'week' | 'month';

/** 合法的周期长度取值（读层校验与后台下拉的**唯一**名单） */
export const PERIOD_LENGTHS: readonly PeriodLength[] = ['week', 'month'];

/**
 * 新口径的缺省配置（`Setting` 没配、或配置非法时用它）。
 *
 * ⚠️ M2 落库前 `periodLength` 的缺省是**唯一**生效的周期口径 —— 要换周期只改这一个字。
 */
export const FREE_BUDGET_DEFAULTS = {
  /** 周期总账：一个用户一个周期的实收 token 上限 */
  chargedTokensPerPeriod: 2_000_000,
  /** 单会话上下文：上下文 + 固定开销 + 输出预留之和 ≤ 它 */
  contextTokensPerSession: 200_000,
  /** 输出预留（单会话上下文里那一桶，也是上游 `max_tokens` 的顶）；缺省 = 产品上限 */
  answerMaxOutputTokens: ANSWER_MAX_OUTPUT_TOKENS,
  /** 周期长度 */
  periodLength: 'month' as PeriodLength,
  /** 游客：一个游客一个周期的实收 token 上限（比登录用户更低；周期长度沿用 `periodLength`） */
  guestTokensPerPeriod: 200_000,
  /** 游客：全站所有游客每天合计的实收 token 上限 */
  guestDailyTokens: 2_000_000,
  /** 上下文压缩（工具裁剪） */
  compaction: DEFAULT_COMPACTION_CONFIG,
} as const;

// `USER_INPUT_LIMITS` / `SELECTION_LIMITS` 在 `src/agent/inputLimits.ts`
// —— 客户端要 import 它们，住在这里会连带拖进别的依赖（见那个文件的头注）。




