import { wrapUntrustedContent } from '@/agent/prompt/untrustedContent';

/** 信封抬头：说清这段载荷是什么。**只许写我们的字面量**（外部字符串一律进载荷） */
const TOOL_RESULT_TITLE = '工具返回';

/**
 * 把工具取回的**载荷原文**封成信封 —— 在线装配与历史回放**共用这一处**，规则只有一份
 *
 * 事件日志里只存**载荷原文 + 脚注**（信封绝不落库：它的定界符由调用 ID 派生，落库等于把围栏规则交给
 * 不可信内容的作者）。两边都拿（载荷, 脚注, 调用 ID）三样重拼，拼出来逐字节一致（同 `wrapTurnContextPayload`）。
 */
export function wrapToolResultPayload(
  payload: string,
  options: { delimiterSeed: string; footnote?: string | null },
): string {
  return wrapUntrustedContent({
    title: TOOL_RESULT_TITLE,
    delimiterSeed: options.delimiterSeed,
    payload,
    footnote: options.footnote,
  });
}
