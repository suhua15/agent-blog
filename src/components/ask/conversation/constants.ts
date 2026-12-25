/** 默认快捷提问建议 */
export const DEFAULT_SUGGESTIONS = [
  '帮我通俗解释这一段',
  '这个说法在文中有什么依据吗？',
  '能针对这里举个实际代码例子吗？',
];

/** 模块级计数器，用于生成稳定唯一的临时消息 ID */
let globalMessageSequence = 0;

/** 生成下一条消息的临时 ID（格式：`{role}_{序号}`） */
export function nextMessageId(role: 'user' | 'assistant' | 'system'): string {
  globalMessageSequence += 1;
  return `${role}_${globalMessageSequence}`;
}
