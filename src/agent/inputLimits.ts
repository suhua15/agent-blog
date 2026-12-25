/**
 * 输入与选区的**长度上界**（🌐 两路公共 · 叶节点，不 import 任何东西）
 *
 * 【为什么单独一个文件】客户端组件 `AskComposer` 要做字数计数，会 import 它；而服务端的额度模块
 * **曾经**要读**真系统提示词**的长度 —— 住在一起时，一条 import 链就把整段提示词拖进了浏览器包
 * （2026-10-10 实测：`.next/static` 的 chunk 里出现完整提示词；A6 验收抓到的）。分开住，链就断了。
 *
 * 【为什么在 `common/`】判据是「删掉任一条钱路它还需要吗？」—— 两条路径都要给提问与选区
 * 设上界，所以它是公共的。**它必须是叶节点**：一旦 import 了什么，客户端又会顺着链条
 * 把服务端的东西拉进包（`eslint.config.mjs` 的 common 层规则只管得到 `common/` 里的依赖，
 * 管不到「谁 import 了我」—— 所以本文件保持零依赖）。
 */

/**
 * 用户提问的硬上限。
 *
 * **刻意不参与收缩阶梯**：无论额度多紧，这个数都不变。
 *
 * 因为「截断」对两种文本的含义完全不同：
 *   - 选区（引用原文 / 章节名）可以被截断 —— 它只是**定位用的背景**；
 *   - 用户的问题**绝不能**被截断 —— 截了之后问的就不是他问的那件事了，
 *     那等于用错误答案冒充正确答案，比直接拒绝糟糕得多。
 *
 * 所以超限一律返回 400 拒绝（见 `agent/turns/parse.ts` 的 `extractAndValidatePrompt`），绝不静默截断。
 *
 * 前后端**必须同源**：服务端校验与 `AskComposer.tsx` 的字数计数都 import 这里，
 * 不得各写一个 1000。
 */
export const USER_INPUT_LIMITS = {
  maxUserPromptChars: 1000,
} as const;

/**
 * 选区字段的长度上界（会话级 `AskSession.quote/heading` 与每轮 `user/message` 的 `selection.quote` / `selection.heading` 共用）
 *
 * 【为什么是「截断」而不是「拒绝」】与用户提问相反：引用原文与章节名只是**定位用的背景**，
 * 砍掉尾巴仍能定位到小节；用户提问截了就换了味道，那条一律拒绝
 *（见上面的 `USER_INPUT_LIMITS.maxUserPromptChars`）。
 *
 * 【为什么只留一份】同一段选区现在要同时落「会话级（展示用）」与「每轮（提示词用）」两处 ——
 * 各写一个数字就会出现「会话里的引用比消息里的长」这类没人查得出来的偏差。
 */
export const SELECTION_LIMITS = {
  quoteMaxChars: 500,
  headingMaxChars: 200,
} as const;
