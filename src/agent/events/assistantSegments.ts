/**
 * 助手答案的**分段装配**（同构纯函数：不碰 DOM、不碰 prisma、不碰 React）
 *
 * 【它解决什么】
 * 一轮里模型可能被调用多次，每次之间夹着工具执行。用户要看的是**按真实时序交错**的
 * 「模型想了什么 / 说了什么 / 工具做了什么」，而不是「一整段拼接好的正文 + 一个脱离上下文的轨迹列表」。
 *
 * 【为什么能从步骤还原出分段】
 * 一条轨迹 = 一次**模型调用**，它请求的工具执行**挂在同一步里**（2026-09-27 起与 dsh 同形：
 * `AgentStepEvent.stepIndex` 数是模型调用，工具块的先后由 `orderInStep` 表达）。
 * 所以按 `(stepIndex, orderInStep)` 走一遍就是真实时序：
 *
 *     步 1（思考 + 正文 A）→ 步 1 的工具块 ×k → 步 2（思考 + 正文 B）
 *
 * 排序用 `compareStepOrder`（**唯一定义处**在 `steps.ts`）：只比 `stepIndex` 会让同一步里的
 * 工具块与模型产出「谁前谁后」变成看运气 —— 它们共享步号。
 *
 * 模型步的产出按它的 `contentBlocks` **到达次序**铺开（思考与正文交错时也如实交错）——
 * 从前是「思考段 + 文字段」两段固定拼接，那背后是一个不成立的假设（「先想完再说」）。
 * 思考块不参与 `coveredChars` 的计数：那个计数解释的是回答正文
 * （`sessionProjection` 的 `turn.answer`），而思考从不进正文（见 `steps.ts` 的 `AgentStepEvent.contentBlocks`）。
 *
 * 【尾部为什么单独处理】
 * 「已经结束的模型步」只能解释正文的前一段；剩下的必然在**末尾**，来源有两种：
 *   ① 正在流式的那次模型调用（它的最后一个 text 块还在增长）；
 *   ② 模型调用失败前已经流出的半截正文（那次调用没有结果对象，快照里只有已流出的块）。
 * 两者都落在末尾，所以「先铺已结束的分段、再把 `content` 的剩余部分接在最后」是对的。
 *
 * ⚠️ 护栏说明**不在此列**：它是一条独立的系统提示行（由 `app/notice` 事件落库、界面另起
 * 一条 `system` 消息），从不掺进回答正文（2026-09-27 起）。
 *
 * ⚠️ 因此本函数**不依赖**「各步 text 块拼起来恰好等于 `content`」这条不变量，
 * 只用「已结束的模型步吃掉了前 N 个字符」这个**必然成立**的事实去定位尾部。
 *
 * 【段间分隔符要一起消费】`content` 是读模型用 `MODEL_STEP_TEXT_SEPARATOR` 把各步正文
 * 拼起来的（`sessionProjection.ts` 的 `turn.answer`）：分隔符不属于任何一步，却不消费它
 * 就会让尾部起点偏小、把答案结尾重复渲染一遍。判定走 `content.startsWith` ——
 * 正文与步文本对不齐时（截断 / 缺步）自动退回原来的行为，不会把位置算过头。
 *
 * 【内容不再被截断】从前某步撞上 `AGENT_STEP_LIMITS.modelContentMaxChars` 时 N 会偏小、
 * 尾部重复渲染一小段 —— 那两条内容上限已于 2026-10-09 删除（理由见 `AGENT_STEP_LIMITS`）。
 */

import { MODEL_STEP_TEXT_SEPARATOR, compareStepOrder, type AgentStepEvent } from '@/agent/events/steps';

/** 助手气泡里的一段：模型的思考过程、模型说的话，或一次工具执行 */
export type AssistantSegment =
  /**
   * 一段思考（模型步里的一个 reasoning 块）
   *
   * `isLatestBlock` = 该步最后一个块（「正在思考」/自动展开的判据）；`isLastReasoningBlock` = 该步
   * 最后一个思考块（步级思考 token 合计只挂它）；`startedAt`/`finishedAt` 是这块首末增量时刻（旧日志没有）。
   */
  | {
      kind: 'thinking';
      key: string;
      step: AgentStepEvent;
      text: string;
      isLatestBlock: boolean;
      isLastReasoningBlock: boolean;
      startedAt?: string;
      finishedAt?: string;
    }
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tool'; key: string; step: AgentStepEvent };

/**
 * 尾部文字段的固定 key
 *
 * 它不对应任何一步。取值刻意落在 `CLIENT_GENERATED_ID_PATTERN` 允许的字符集内、
 * 且不会是 UUID 形态，避免与真实步 ID 相撞。
 */
const TRAILING_TEXT_SEGMENT_KEY = 'assistant_trailing_text';

/**
 * 把「本轮的正文」与「本轮的步骤轨迹」装配成交错的分段
 *
 * 纯函数：同样的入参必然得到同样的结果，因此可以在每次流式增量后直接重算。
 * 传入空的 `steps` 时会退化成**单个文字段**（等于直接渲染 `content`）——
 * 免费路径没有步骤、以及本次改动之前的历史行，都走这条路径，行为与从前完全一致。
 */
export function buildAssistantSegments(
  content: string,
  steps: readonly AgentStepEvent[],
): AssistantSegment[] {
  const orderedSteps = [...steps].sort(compareStepOrder);

  const segments: AssistantSegment[] = [];
  /** 已被「已结束的模型步」解释掉的正文长度（UTF-16 码元数，与 `String.prototype.length` 同口径） */
  let coveredChars = 0;

  for (const step of orderedSteps) {
    if (step.kind === 'tool') {
      segments.push({ kind: 'tool', key: step.id, step });
      continue;
    }

    // 按**块的到达次序**铺开：思考与正文交错时，界面上也按真实次序交错。
    // 思考块**不参与** `coveredChars` 计数（那个计数解释的是回答正文，而思考从不进正文）。
    const blocks = step.contentBlocks;
    /** 该步**最后一个有内容的思考块**下标：步级思考 token 合计只挂在它上面 */
    let lastReasoningIndex = -1;
    blocks.forEach((block, index) => {
      if (block.type === 'reasoning' && block.text) lastReasoningIndex = index;
    });
    let producedText = false;
    blocks.forEach((block, index) => {
      if (!block.text) return;
      const isLatestBlock = index === blocks.length - 1;

      if (block.type === 'reasoning') {
        segments.push({
          kind: 'thinking',
          key: `${step.id}:block:${index}`,
          step,
          text: block.text,
          isLatestBlock,
          isLastReasoningBlock: index === lastReasoningIndex,
          startedAt: block.startedAt,
          finishedAt: block.finishedAt,
        });
        return;
      }

      segments.push({ kind: 'text', key: `${step.id}:block:${index}`, text: block.text });
      coveredChars += block.text.length;
      producedText = true;
    });

    // 模型一句话不说直接要工具是正常形态 —— 不产生空文字段（界面上那是一块无意义的留白）
    if (!producedText) continue;

    // 步与步之间还有读模型插入的分隔符（`turn.answer` 用 `MODEL_STEP_TEXT_SEPARATOR` 拼接）。
    // 它不属于任何一步，却实实在在占着正文的位置：不在这里一起消费掉，`coveredChars`
    // 就会比真实位置小 `分隔符长度 × (段数 − 1)`，尾部切片从答案中间开始 ——
    // 界面上表现为「答案最后几个字被重复渲染一遍」（两段正文 + 一次工具即可复现）。
    // 判定用 `startsWith`：正文与步文本对不齐时（截断 / 缺步）自动退回原行为，不会算过头。
    if (content.startsWith(MODEL_STEP_TEXT_SEPARATOR, coveredChars)) {
      coveredChars += MODEL_STEP_TEXT_SEPARATOR.length;
    }
  }

  const trailingText = coveredChars < content.length ? content.slice(coveredChars) : '';
  if (trailingText) {
    segments.push({ kind: 'text', key: TRAILING_TEXT_SEGMENT_KEY, text: trailingText });
  }

  return segments;
}
