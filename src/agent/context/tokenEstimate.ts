/**
 * token 折算的**系数与纯函数**（🌐 多路公共 · 同构：不碰 `prisma`，也不许并进任何拖服务端的模块）。
 * 消费者：结算兜底与单会话上下文（`turns/usage.ts`）、界面圆环（`context/contextUsage.ts`，跑在客户端）。
 * ⚠️ 系数是**典型值**口径（≈ 真实），不是上界 —— 预扣要的上界走 `usage.ts` 的 `reservationChars`，不读这里。
 */

export const COST_MODEL = {
  // ↓ 这三条可被 `Setting` 行 `ask.tokenEstimate` 覆盖（校准不发版）
  /**
   * **非 ASCII 字符**每个折算多少个 token（★ 待校准）：汉字 / 假名 / 韩文 / emoji / 全角标点 /
   * 西里尔 / 阿拉伯 / 泰文等（分界线是 ASCII 边界，**不叫 CJK** —— 俄文和 emoji 也在这里）。
   * ⚠️ 取的是**典型值**（中文 ≈ 1 token/字），不是上界；要上界走 `usage.ts` 的 `reservationChars` 字符代理。
   */
  nonAsciiTokensPerChar: 1,
  /**
   * **ASCII 字符**每多少个折算 1 个 token（★ 待校准）：英文说「约 4 个字符 1 个 token」，
   * 所以这里是 charsPerToken、上面是 tokensPerChar —— 方向相反是因为各自取描述里最自然的说法。
   */
  asciiCharsPerToken: 4,
  /** 每条消息在协议层的固定开销（role 字段、分隔符等），按 token 计 */
  perMessageOverheadTokens: 8,
} as const;

/** 成本模型的形状（便于测试时传入替身，以及未来按 provider 分档） */
export interface CostModel {
  nonAsciiTokensPerChar: number;
  asciiCharsPerToken: number;
  perMessageOverheadTokens: number;
}

/** 一次字符统计的两种计数：典型值按码点，预扣上界按 UTF-16 码元 */
export interface TextCharacterMeasure {
  /** ASCII 字符数（按码点） */
  asciiChars: number;
  /** 非 ASCII 字符数（按码点；emoji 算 1 个） */
  nonAsciiChars: number;
  /** UTF-16 码元数（= `text.length`；emoji 代理对算 2 个） */
  utf16Units: number;
}

/**
 * 一次遍历同时给出 ASCII / 非 ASCII 字符数与 UTF-16 码元数。
 * 典型 token 用码点口径，预扣字符上界用码元口径 —— 两者不能互相替代。
 */
export function measureTextCharacters(text: string): TextCharacterMeasure {
  let asciiChars = 0;
  let nonAsciiChars = 0;
  for (const character of text) {
    if (character.codePointAt(0)! <= 0x7f) {
      asciiChars += 1;
    } else {
      nonAsciiChars += 1;
    }
  }
  return { asciiChars, nonAsciiChars, utf16Units: text.length };
}

/** 按一次字符统计折算典型 token（公式唯一出处） */
export function tokensFromCharacterMeasure(
  measure: TextCharacterMeasure,
  costModel: CostModel = COST_MODEL,
): number {
  return Math.ceil(measure.asciiChars / costModel.asciiCharsPerToken) + measure.nonAsciiChars * costModel.nonAsciiTokensPerChar;
}

/**
 * 文本 → token（**按字符类别**折算：ASCII 每 `asciiCharsPerToken` 个算 1 个，非 ASCII 每个算
 * `nonAsciiTokensPerChar` 个）。用途：结算兜底记账、单会话上下文的空间判定、上下文档位（圆环）。
 * ⚠️ 没有跨 provider 的通用 tokenizer，这是**估算**；系数按典型值取，**不保证是上界**。
 */
export function estimateTokensFromText(text: string, costModel: CostModel = COST_MODEL): number {
  return tokensFromCharacterMeasure(measureTextCharacters(text), costModel);
}

// ══════════════════════════════════════════════════════════════════
// 可配置的三条系数（`Setting` 行 `ask.tokenEstimate`）
// ══════════════════════════════════════════════════════════════════

/** 进配置的只有**系数**这三条（校准范围见 `01` §9.6；显示用的假设值已随 P0-18 删除） */
export interface TokenCostCoefficients {
  nonAsciiTokensPerChar: number;
  asciiCharsPerToken: number;
  perMessageOverheadTokens: number;
}

/** 系数配置的缺省值 —— 唯一出处是 `COST_MODEL`，别把数字抄第二遍 */
export const DEFAULT_TOKEN_COST_COEFFICIENTS: TokenCostCoefficients = {
  nonAsciiTokensPerChar: COST_MODEL.nonAsciiTokensPerChar,
  asciiCharsPerToken: COST_MODEL.asciiCharsPerToken,
  perMessageOverheadTokens: COST_MODEL.perMessageOverheadTokens,
};

/** 系数配置的校验结果 */
export type TokenCostParseResult =
  { ok: true; coefficients: TokenCostCoefficients } | { ok: false; problems: string[] };

/**
 * 校验 `ask.tokenEstimate` 的 JSON 值（同构层：将来客户端校验接口返回值也用这一份）。
 * 三条系数必须**齐全且是有限正数**（缺一条就整体回落，不拼半份配置）；出现名单外的键也判失败 ——
 * 打错一个键名（如 `asciiCharPerToken`）若被静默忽略，站长看到的是「保存成功但一点没生效」。
 */
export function parseAndValidateTokenCost(value: unknown): TokenCostParseResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, problems: ['配置必须是一个对象'] };
  }

  const record = value as Record<string, unknown>;
  const coefficientKeys: Array<keyof TokenCostCoefficients> = [
    'nonAsciiTokensPerChar',
    'asciiCharsPerToken',
    'perMessageOverheadTokens',
  ];
  const problems: string[] = [];

  for (const key of Object.keys(record)) {
    if (!coefficientKeys.includes(key as keyof TokenCostCoefficients)) {
      problems.push(`未知字段 ${key}`);
    }
  }

  const coefficients = {} as TokenCostCoefficients;
  for (const key of coefficientKeys) {
    const raw = record[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      problems.push(`${key} 必须是大于 0 的有限数字`);
      continue;
    }
    coefficients[key] = raw;
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, coefficients };
}
