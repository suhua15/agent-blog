import { NextResponse } from 'next/server';
import { USER_INPUT_LIMITS, SELECTION_LIMITS } from '@/agent/inputLimits';
import { CLIENT_GENERATED_ID_PATTERN, truncateStepField } from '@/agent/events/steps';
import type { TurnSelectionInput } from '@/agent/types';

export function extractAndValidatePrompt(body: unknown): string | Response {
  const b = (body ?? {}) as Record<string, unknown>;
  const prompt = typeof b.content === 'string' ? b.content.trim() : '';

  if (!prompt) {
    return NextResponse.json({ error: '问题内容不能为空' }, { status: 400 });
  }

  // 超长必须【拒绝】，不能静默截断。
  // 选区（引用 / 章节名）可以截断 —— 它只是定位用的背景；但用户的问题一旦截断，问的就不是他问的那件事了 ——
  // 那等于用错误答案冒充正确答案，比直接拒绝糟得多。
  const { maxUserPromptChars } = USER_INPUT_LIMITS;
  if (prompt.length > maxUserPromptChars) {
    return NextResponse.json(
      {
        error: `提问过长（${prompt.length} 字），请精简到 ${maxUserPromptChars} 字以内`,
        code: 'prompt_too_long',
        retryable: false,
      },
      { status: 400 },
    );
  }

  return prompt;
}

/**
 * 解析**请求幂等键** `clientRequestId`（可缺省）：由客户端铸，一次发送动作一个
 * 形状按 `CLIENT_GENERATED_ID_PATTERN`；error中不要给出具体形状，避免被攻击
 * ⚠️ 非法一律 400，不静默降级成「没有键」；缺省即不认领（服务端代铸等于每次都是新键）。
 */
export function extractClientRequestId(body: unknown): string | null | Response {
  const b = (body ?? {}) as Record<string, unknown>;
  const raw = b.clientRequestId;
  if (raw === undefined || raw === null) return null;

  if (typeof raw !== 'string' || !CLIENT_GENERATED_ID_PATTERN.test(raw)) {
    return NextResponse.json(
      { error: 'clientRequestId 形状非法', code: 'invalid_client_request_id', retryable: false },
      { status: 400 },
    );
  }

  return raw;
}

/**
 * 截断**本轮选区**（可缺省）：`quote` / `heading` 按**码点**截断 —— 它们只是定位用的背景，
 * 砍掉尾巴仍能定位到小节；提问则截了就换了味道，那条一律拒绝（见 `extractAndValidatePrompt`）。
 */
export function truncateSelection(body: unknown): TurnSelectionInput {
  const b = (body ?? {}) as Record<string, unknown>;

  const rawQuote = typeof b.quote === 'string' ? b.quote.trim() : '';
  const rawHeading = typeof b.heading === 'string' ? b.heading.trim() : '';

  return {
    quote: rawQuote ? truncateStepField(rawQuote, SELECTION_LIMITS.quoteMaxChars).text : null,
    heading: rawHeading ? truncateStepField(rawHeading, SELECTION_LIMITS.headingMaxChars).text : null,
  };
}

/**
 * 解析**文章 id**（可缺省）：只用来在**首轮**建会话行时关联文章（列表与检索读那三列）。
 * ⚠️ 收 id、不收 slug：slug 是对外的**页面地址**（唯一但**可变**），只在 URL 里用；关联一律按 id。
 * 不截断 —— 它只当一次**主键点查**的键（查不到就是关联不到文章），不是要展示的内容。
 */
export function extractArticleId(body: unknown): string | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const raw = b.articleId;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}
