/**
 * 免费额度配置的**唯一读写层**（仅服务端）：读 = 一次 `findMany` 返回一份配置；写 = 整份覆盖 + 一条留痕。
 * 同一次请求里读两次会出现两个口径（历史按一份取、`max_tokens` 按另一份算）且事后无法解释 ⇒ 进门读一次、沿调用链传下去。
 * 口径的唯一出处：docs/topics/划词问答agent/免费路径/01-额度与预算模型.md §1.7 / §10（缺省值与常量在同构的 `budget.ts`）。
 */

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import {
  DEFAULT_COMPACTION_CONFIG,
  FREE_BUDGET_DEFAULTS,
  MIN_USABLE_OUTPUT_TOKENS,
  PERIOD_LENGTHS,
  type CompactionConfig,
  type PeriodLength,
} from '@/agent/quota/budget';
import { TOOL_RESULT_PRUNE_MARKER } from '@/agent/events/toolResultPrune';
import {
  COST_MODEL,
  DEFAULT_TOKEN_COST_COEFFICIENTS,
  parseAndValidateTokenCost,
  type CostModel,
  type TokenCostCoefficients,
} from '@/agent/context/tokenEstimate';

/** 数据库操作客户端联合类型（支持单例及事务客户端） */
export type BudgetDbClient = Prisma.TransactionClient | typeof prisma;

const SETTING_KEYS = {
  /** 周期总账（M2 消费） */
  chargedTokensPerPeriod: 'ask.chargedTokensPerPeriod',
  /** 单会话上下文（M4 消费） */
  contextTokensPerSession: 'ask.contextTokensPerSession',
  /** 输出预留 / 上游 `max_tokens` 的顶（M5 起可改） */
  answerMaxOutputTokens: 'ask.answerMaxOutputTokens',
  /** 周期长度（M2 消费） */
  periodLength: 'ask.periodLength',
  /** 折算系数（字符 --> token的换算率，一行 JSON；校准不发版） */
  tokenCost: 'ask.tokenEstimate',
  /** 工具结果裁剪：总开关 / 触发水位 / 头部字符 / 尾部预算 */
  compactionAutoEnabled: 'ask.compaction.autoEnabled',
  compactionTriggerRatio: 'ask.compaction.triggerRatio',
  compactionHeadChars: 'ask.compaction.toolResultHeadChars',
  compactionTailChars: 'ask.compaction.toolResultTailChars',
  /** 摘要：总开关 / 手动开关 / 正文上限（请求时另加思考 headroom） */
  compactionSummaryEnabled: 'ask.compaction.summaryEnabled',
  compactionManualEnabled: 'ask.compaction.manualEnabled',
  compactionSummaryMaxTokens: 'ask.compaction.summaryMaxTokens',
} as const;

/** 中段标记的码点长度：尾部预算必须大于它（实际尾部 = 预算 − 它） */
const PRUNE_MARKER_CHARS = Array.from(TOOL_RESULT_PRUNE_MARKER).length;

/** 裁剪配置的合法区间（读层回落与后台校验共用这一份） */
const COMPACTION_LIMITS = {
  ratioMin: 0.1,
  ratioMax: 0.95,
  minHeadPlusTail: 200,
  summaryTokensMin: 256,
  summaryTokensMax: 4_096,
} as const;

/** 一次请求用到的**全部**额度配置：一份对象 = 一个口径，别再分头读库 */
export interface FreeBudgetConfig {
  /** 周期总账的上限：一个用户一个周期的实收 token 上限 */
  chargedTokensPerPeriod: number;
  /** 单会话上下文的上限：上下文 + 固定开销 + 输出预留之和 ≤ 它 */
  contextTokensPerSession: number;
  /** 输出预留的顶（`max_tokens`）：单轮答案的产品上限，思考与回答共用 */
  answerMaxOutputTokens: number;
  /** 周期长度：只决定账本怎么分组（ISO 周 / 自然月） */
  periodLength: PeriodLength;
  /** 折算系数（校准不发版）；`assumed*` 那几个仍是代码常量 */
  costModel: CostModel;
  /** 上下文压缩（工具结果裁剪） */
  compaction: CompactionConfig;
}

function parsePositiveInteger(raw: string | null | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** 布尔：只认 `'true' / 'false'`，其余回落缺省（不认 `'1'`，写错就是没配） */
function parseBoolean(raw: string | null | undefined, fallback: boolean): boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fallback;
}

/**
 * 工具裁剪配置：逐项回落缺省后再查两条跨栏约束（`tail > 标记长度`、`head + tail ≥ 200`），
 * 不满足就整组回落 —— 半份配置比没有更难排查。
 */
function parseCompactionConfig(valueByKey: Map<string, string>): CompactionConfig {
  const ratioRaw = Number.parseFloat(valueByKey.get(SETTING_KEYS.compactionTriggerRatio) ?? '');
  const triggerRatio =
    Number.isFinite(ratioRaw) && ratioRaw >= COMPACTION_LIMITS.ratioMin && ratioRaw <= COMPACTION_LIMITS.ratioMax
      ? ratioRaw
      : DEFAULT_COMPACTION_CONFIG.triggerRatio;
  const toolResultHeadChars = parsePositiveInteger(
    valueByKey.get(SETTING_KEYS.compactionHeadChars),
    DEFAULT_COMPACTION_CONFIG.toolResultHeadChars,
  );
  const toolResultTailChars = parsePositiveInteger(
    valueByKey.get(SETTING_KEYS.compactionTailChars),
    DEFAULT_COMPACTION_CONFIG.toolResultTailChars,
  );
  const autoEnabled = parseBoolean(
    valueByKey.get(SETTING_KEYS.compactionAutoEnabled),
    DEFAULT_COMPACTION_CONFIG.autoEnabled,
  );
  const summaryEnabled = parseBoolean(
    valueByKey.get(SETTING_KEYS.compactionSummaryEnabled),
    DEFAULT_COMPACTION_CONFIG.summaryEnabled,
  );
  const manualEnabled = parseBoolean(
    valueByKey.get(SETTING_KEYS.compactionManualEnabled),
    DEFAULT_COMPACTION_CONFIG.manualEnabled,
  );
  const summaryRaw = Number.parseInt(valueByKey.get(SETTING_KEYS.compactionSummaryMaxTokens) ?? '', 10);
  const summaryMaxTokens =
    Number.isFinite(summaryRaw) && summaryRaw >= COMPACTION_LIMITS.summaryTokensMin && summaryRaw <= COMPACTION_LIMITS.summaryTokensMax
      ? summaryRaw
      : DEFAULT_COMPACTION_CONFIG.summaryMaxTokens;

  const valid =
    toolResultTailChars > PRUNE_MARKER_CHARS && toolResultHeadChars + toolResultTailChars >= COMPACTION_LIMITS.minHeadPlusTail;
  return valid
    ? { autoEnabled, triggerRatio, toolResultHeadChars, toolResultTailChars, summaryEnabled, manualEnabled, summaryMaxTokens }
    : { ...DEFAULT_COMPACTION_CONFIG, autoEnabled };
}

/** 周期长度：只认 `PERIOD_LENGTHS` 里的值，其余一律回落缺省 */
function parsePeriodLength(raw: string | null | undefined): PeriodLength {
  return PERIOD_LENGTHS.find((candidate) => candidate === raw) ?? FREE_BUDGET_DEFAULTS.periodLength;
}

/**
 * `ask.tokenEstimate` 那一行 JSON。
 *
 * 配置一律当**不可信**：缺项 / 写坏 / 多键 → 整体回落代码缺省并打日志，绝不静默变成 0。
 */
function parseTokenCostCoefficients(raw: string | null | undefined): TokenCostCoefficients {
  if (!raw) return DEFAULT_TOKEN_COST_COEFFICIENTS;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn('[Ask Budget] 系数配置不是合法 JSON，已回退代码缺省', { key: SETTING_KEYS.tokenCost });
    return DEFAULT_TOKEN_COST_COEFFICIENTS;
  }

  const result = parseAndValidateTokenCost(parsed);
  if (!result.ok) {
    console.warn('[Ask Budget] 系数配置结构校验失败，已回退代码缺省', {
      key: SETTING_KEYS.tokenCost,
      problems: result.problems,
    });
    return DEFAULT_TOKEN_COST_COEFFICIENTS;
  }

  return result.coefficients;
}

/**
 * 上一次打印过日志的配置签名 —— 只在「首次」或「配置变化」时打印，既不刷屏、改配置又一定有记录
 */
let lastLoggedSignature: string | null = null;

/**
 * 读取当前生效的额度配置（**一次请求读一次**，调用方拿着它沿调用链传下去）。
 *
 * 一次 `findMany` 取回全部键，**不做进程内缓存**：本地点查 0.1~0.5ms（01 §10.3），
 * 换来「改配置不发版、不重启即生效」。
 */
export async function readFreeBudgetConfig(client: BudgetDbClient = prisma): Promise<FreeBudgetConfig> {
  const rows = await client.setting.findMany({
    where: { key: { in: Object.values(SETTING_KEYS) } },
    select: { key: true, value: true },
  });
  const valueByKey = new Map(rows.map((row) => [row.key, row.value]));

  const chargedTokensPerPeriod = parsePositiveInteger(
    valueByKey.get(SETTING_KEYS.chargedTokensPerPeriod),
    FREE_BUDGET_DEFAULTS.chargedTokensPerPeriod,
  );
  const contextTokensPerSession = parsePositiveInteger(
    valueByKey.get(SETTING_KEYS.contextTokensPerSession),
    FREE_BUDGET_DEFAULTS.contextTokensPerSession,
  );
  const answerMaxOutputTokens = parsePositiveInteger(
    valueByKey.get(SETTING_KEYS.answerMaxOutputTokens),
    FREE_BUDGET_DEFAULTS.answerMaxOutputTokens,
  );
  const periodLength = parsePeriodLength(valueByKey.get(SETTING_KEYS.periodLength));
  const costModel: CostModel = {
    ...COST_MODEL,
    ...parseTokenCostCoefficients(valueByKey.get(SETTING_KEYS.tokenCost)),
  };
  const compaction = parseCompactionConfig(valueByKey);

  const signature = [
    chargedTokensPerPeriod,
    contextTokensPerSession,
    answerMaxOutputTokens,
    periodLength,
    costModel.nonAsciiTokensPerChar,
    costModel.asciiCharsPerToken,
    costModel.perMessageOverheadTokens,
  ].join('|');

  if (signature !== lastLoggedSignature) {
    lastLoggedSignature = signature;
    console.info(
      `[Ask Budget] chargedTokensPerPeriod=${chargedTokensPerPeriod}, ` +
        `contextTokensPerSession=${contextTokensPerSession}, ` +
        `answerMaxOutputTokens=${answerMaxOutputTokens}, periodLength=${periodLength}, ` +
        `系数={nonAsciiTokensPerChar: ${costModel.nonAsciiTokensPerChar}, ` +
        `asciiCharsPerToken: ${costModel.asciiCharsPerToken}, ` +
        `perMessageOverheadTokens: ${costModel.perMessageOverheadTokens}}`,
    );
  }

  return {
    chargedTokensPerPeriod,
    contextTokensPerSession,
    answerMaxOutputTokens,
    periodLength,
    costModel,
    compaction,
  };
}

/** 代码缺省的那一份（`Setting` 一行都没配时生效；后台拿它显示「跟随缺省」） */
export const DEFAULT_FREE_BUDGET_CONFIG: FreeBudgetConfig = {
  ...FREE_BUDGET_DEFAULTS,
  costModel: COST_MODEL,
  compaction: DEFAULT_COMPACTION_CONFIG,
};

// ══════════════════════════════════════════════════════════════════
// 后台配置面（M5 / P0-17）：线形状、校验、整体覆盖保存
// ══════════════════════════════════════════════════════════════════

/**
 * 线形状：后台表单与 `GET` / `PUT` 共用的那一份 —— 与 `FreeBudgetConfig` 只差系数那一栏。
 * 能配的只有**三条系数**（`01` §9.6 的校准范围）。
 */
export interface FreeBudgetPayload {
  chargedTokensPerPeriod: number;
  contextTokensPerSession: number;
  answerMaxOutputTokens: number;
  periodLength: PeriodLength;
  coefficients: TokenCostCoefficients;
  compaction: CompactionConfig;
}

/** 内部配置 → 线形状（`GET` 回给后台的就是它） */
export function toFreeBudgetPayload(config: FreeBudgetConfig): FreeBudgetPayload {
  return {
    chargedTokensPerPeriod: config.chargedTokensPerPeriod,
    contextTokensPerSession: config.contextTokensPerSession,
    answerMaxOutputTokens: config.answerMaxOutputTokens,
    periodLength: config.periodLength,
    coefficients: coefficientsOf(config.costModel),
    compaction: config.compaction,
  };
}

/** 后台提交的裁剪配置：四栏齐全、区间合法，且 `tail > 标记长度` / `head + tail ≥ 200` */
function parseCompactionPayload(
  value: unknown,
): { ok: true; config: CompactionConfig; problems: [] } | { ok: false; config: null; problems: string[] } {
  const problems: string[] = [];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, config: null, problems: ['compaction 必须是对象'] };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (
      ![
        'autoEnabled',
        'triggerRatio',
        'toolResultHeadChars',
        'toolResultTailChars',
        'summaryEnabled',
        'manualEnabled',
        'summaryMaxTokens',
      ].includes(key)
    ) {
      problems.push(`compaction 的未知字段 ${key}`);
    }
  }

  if (typeof record.autoEnabled !== 'boolean') problems.push('compaction.autoEnabled 必须是布尔');
  const triggerRatio = record.triggerRatio;
  if (
    typeof triggerRatio !== 'number' ||
    !Number.isFinite(triggerRatio) ||
    triggerRatio < COMPACTION_LIMITS.ratioMin ||
    triggerRatio > COMPACTION_LIMITS.ratioMax
  ) {
    problems.push(`compaction.triggerRatio 必须在 ${COMPACTION_LIMITS.ratioMin}–${COMPACTION_LIMITS.ratioMax} 之间`);
  }
  const head = record.toolResultHeadChars;
  const tail = record.toolResultTailChars;
  if (typeof head !== 'number' || !Number.isSafeInteger(head) || head < 1) {
    problems.push('compaction.toolResultHeadChars 必须是 ≥ 1 的整数');
  }
  if (typeof tail !== 'number' || !Number.isSafeInteger(tail) || tail <= PRUNE_MARKER_CHARS) {
    problems.push(`compaction.toolResultTailChars 必须是 > ${PRUNE_MARKER_CHARS}（标记长度）的整数`);
  }
  if (
    typeof head === 'number' &&
    typeof tail === 'number' &&
    Number.isSafeInteger(head) &&
    Number.isSafeInteger(tail) &&
    head + tail < COMPACTION_LIMITS.minHeadPlusTail
  ) {
    problems.push(`compaction 的 head + tail 必须 ≥ ${COMPACTION_LIMITS.minHeadPlusTail}`);
  }

  if (typeof record.summaryEnabled !== 'boolean') problems.push('compaction.summaryEnabled 必须是布尔');
  if (typeof record.manualEnabled !== 'boolean') problems.push('compaction.manualEnabled 必须是布尔');
  const summaryTokens = record.summaryMaxTokens;
  if (
    typeof summaryTokens !== 'number' ||
    !Number.isSafeInteger(summaryTokens) ||
    summaryTokens < COMPACTION_LIMITS.summaryTokensMin ||
    summaryTokens > COMPACTION_LIMITS.summaryTokensMax
  ) {
    problems.push(
      `compaction.summaryMaxTokens 必须是 ${COMPACTION_LIMITS.summaryTokensMin}–${COMPACTION_LIMITS.summaryTokensMax} 的整数`,
    );
  }

  if (problems.length > 0) return { ok: false, config: null, problems };
  return {
    ok: true,
    config: {
      autoEnabled: record.autoEnabled as boolean,
      triggerRatio: triggerRatio as number,
      toolResultHeadChars: head as number,
      toolResultTailChars: tail as number,
      summaryEnabled: record.summaryEnabled as boolean,
      manualEnabled: record.manualEnabled as boolean,
      summaryMaxTokens: summaryTokens as number,
    },
    problems: [],
  };
}

/**
 * 校验后台提交的整份配置（全量覆盖）。除结构与取值外，多两条**业务线**：
 * 输出上限不得低于地板（低于它谁都问不了）、不得 ≥ 会话预算（否则单会话上下文每轮都拒，比答得短严重得多）。
 * 未知字段一律判失败 —— 打错键名若被静默忽略，站长看到的是「保存成功但一点没生效」。
 */
export function parseAndValidateFreeBudgetPayload(
  value: unknown,
): { ok: true; config: FreeBudgetConfig } | { ok: false; problems: string[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, problems: ['配置必须是一个对象'] };
  }

  const record = value as Record<string, unknown>;
  const knownKeys = [
    'chargedTokensPerPeriod',
    'contextTokensPerSession',
    'answerMaxOutputTokens',
    'periodLength',
    'coefficients',
    'compaction',
  ];
  const problems: string[] = [];
  for (const key of Object.keys(record)) {
    if (!knownKeys.includes(key)) problems.push(`未知字段 ${key}`);
  }

  const readInteger = (key: string, min: number): number | null => {
    const raw = record[key];
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min) {
      problems.push(`${key} 必须是 ≥ ${min} 的整数`);
      return null;
    }
    return raw;
  };

  const chargedTokensPerPeriod = readInteger('chargedTokensPerPeriod', 1);
  const contextTokensPerSession = readInteger('contextTokensPerSession', 1);
  const answerMaxOutputTokens = readInteger('answerMaxOutputTokens', MIN_USABLE_OUTPUT_TOKENS);
  const periodLength = PERIOD_LENGTHS.find((candidate) => candidate === record.periodLength);
  if (!periodLength) problems.push(`periodLength 只能是：${PERIOD_LENGTHS.join(' / ')}`);

  const coefficientResult = parseAndValidateTokenCost(record.coefficients);
  if (!coefficientResult.ok) problems.push(...coefficientResult.problems);

  const compaction = parseCompactionPayload(record.compaction);
  problems.push(...compaction.problems);

  // 跨栏约束（都解析成功才比，免得拿回落值报一句假问题）
  if (
    answerMaxOutputTokens !== null &&
    contextTokensPerSession !== null &&
    answerMaxOutputTokens >= contextTokensPerSession
  ) {
    problems.push('answerMaxOutputTokens 必须小于 contextTokensPerSession，否则每一轮都会被单会话上下文拒掉');
  }

  if (
    problems.length > 0 ||
    chargedTokensPerPeriod === null ||
    contextTokensPerSession === null ||
    answerMaxOutputTokens === null ||
    !periodLength ||
    !coefficientResult.ok ||
    !compaction.ok
  ) {
    return { ok: false, problems };
  }

  return {
    ok: true,
    config: {
      chargedTokensPerPeriod,
      contextTokensPerSession,
      answerMaxOutputTokens,
      periodLength,
      costModel: { ...COST_MODEL, ...coefficientResult.coefficients },
      compaction: compaction.config,
    },
  };
}

/**
 * 整体覆盖保存：五行 `Setting` 一个事务写下去，再把「谁 / 何时 / 旧生效值 → 新值」打进日志（留痕）。
 * ⚠️ `Setting` 没有时间列，留痕只能落在日志里（`01` §10.4 ③）—— 想查谁改的就翻服务器日志。
 * ⚠️ 改的只是**往后**：老用户本周期额度是行内快照，改这里不动他们（要动得走运维批量调整，M6）。
 */
export async function saveFreeBudgetConfig(
  next: FreeBudgetConfig,
  actor: { id: string; name: string },
): Promise<void> {
  const previous = await readFreeBudgetConfig();
  const rows = [
    { key: SETTING_KEYS.chargedTokensPerPeriod, value: String(next.chargedTokensPerPeriod) },
    { key: SETTING_KEYS.contextTokensPerSession, value: String(next.contextTokensPerSession) },
    { key: SETTING_KEYS.answerMaxOutputTokens, value: String(next.answerMaxOutputTokens) },
    { key: SETTING_KEYS.periodLength, value: next.periodLength },
    { key: SETTING_KEYS.tokenCost, value: JSON.stringify(coefficientsOf(next.costModel)) },
    { key: SETTING_KEYS.compactionAutoEnabled, value: String(next.compaction.autoEnabled) },
    { key: SETTING_KEYS.compactionTriggerRatio, value: String(next.compaction.triggerRatio) },
    { key: SETTING_KEYS.compactionHeadChars, value: String(next.compaction.toolResultHeadChars) },
    { key: SETTING_KEYS.compactionTailChars, value: String(next.compaction.toolResultTailChars) },
    { key: SETTING_KEYS.compactionSummaryEnabled, value: String(next.compaction.summaryEnabled) },
    { key: SETTING_KEYS.compactionManualEnabled, value: String(next.compaction.manualEnabled) },
    { key: SETTING_KEYS.compactionSummaryMaxTokens, value: String(next.compaction.summaryMaxTokens) },
  ];

  await prisma.$transaction(
    rows.map((row) =>
      prisma.setting.upsert({ where: { key: row.key }, update: { value: row.value }, create: row }),
    ),
  );

  console.info('[Ask Budget] 配置已更新', {
    by: `${actor.name}(${actor.id})`,
    at: new Date().toISOString(),
    changes: describeConfigChanges(previous, next),
  });
}

/** 从 `CostModel` 里挑出**可配置的三条**（其余是显示假设，不落库） */
function coefficientsOf(costModel: CostModel): TokenCostCoefficients {
  const { nonAsciiTokensPerChar, asciiCharsPerToken, perMessageOverheadTokens } = costModel;
  return { nonAsciiTokensPerChar, asciiCharsPerToken, perMessageOverheadTokens };
}

/** 逐项对比新旧配置，只列出**变了的**那些 —— 留痕要能一眼看出改了哪一栏 */
function describeConfigChanges(previous: FreeBudgetConfig, next: FreeBudgetConfig): string[] {
  const entries: Array<[string, string | number, string | number]> = [
    ['chargedTokensPerPeriod', previous.chargedTokensPerPeriod, next.chargedTokensPerPeriod],
    ['contextTokensPerSession', previous.contextTokensPerSession, next.contextTokensPerSession],
    ['answerMaxOutputTokens', previous.answerMaxOutputTokens, next.answerMaxOutputTokens],
    ['periodLength', previous.periodLength, next.periodLength],
    ['nonAsciiTokensPerChar', previous.costModel.nonAsciiTokensPerChar, next.costModel.nonAsciiTokensPerChar],
    ['asciiCharsPerToken', previous.costModel.asciiCharsPerToken, next.costModel.asciiCharsPerToken],
    ['perMessageOverheadTokens', previous.costModel.perMessageOverheadTokens, next.costModel.perMessageOverheadTokens],
    ['compaction.autoEnabled', String(previous.compaction.autoEnabled), String(next.compaction.autoEnabled)],
    ['compaction.triggerRatio', previous.compaction.triggerRatio, next.compaction.triggerRatio],
    ['compaction.toolResultHeadChars', previous.compaction.toolResultHeadChars, next.compaction.toolResultHeadChars],
    ['compaction.toolResultTailChars', previous.compaction.toolResultTailChars, next.compaction.toolResultTailChars],
    ['compaction.summaryEnabled', String(previous.compaction.summaryEnabled), String(next.compaction.summaryEnabled)],
    ['compaction.manualEnabled', String(previous.compaction.manualEnabled), String(next.compaction.manualEnabled)],
    ['compaction.summaryMaxTokens', previous.compaction.summaryMaxTokens, next.compaction.summaryMaxTokens],
  ];

  return entries
    .filter(([, before, after]) => before !== after)
    .map(([name, before, after]) => `${name}: ${before} → ${after}`);
}
