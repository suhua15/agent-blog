/**
 * 模型一次调用的**有序产出块**（🌐 公共）
 *
 * 【它解决什么】上游把一次生成切成两条增量流下发：`reasoning_content`（思考）与 `content`（正文）。
 * 从前我们把它累计成两个字符串、落库时按固定次序拼成 `[reasoning, text]` —— 真实次序一旦不是
 * 「先想完、再说」（真交错，或别的端点行为不同），日志里就看不出来。这里用一个**有序数组**承载，
 * 次序 = 增量到达次序。
 *
 * 只含 `text` / `reasoning`：工具调用不进这里 —— 它是那次调用的**协议字段**
 * （`LoopAssistantMessage.toolCalls`），与内容块不共享一条次序轴。
 *
 * 【为什么单独一个模块】它同时被循环（产出）、事件形状（落库）、投影与分段（读取）使用：
 * 放进 `agentLoop.ts` 会让 `events/steps.ts` 反向依赖循环内核（`loopGuards` 已经 import 了 steps，
 * 再加一条就是环），放进 `events/` 又让循环依赖事件形状。本模块**不依赖任何东西**，两边都只依赖它。
 */

/** 模型产出块：一次调用的一个**连续段**（同类型增量续写同一块） */
export interface ModelOutputBlock {
  type: 'text' | 'reasoning';
  text: string;
  /** 该块**第一条增量**到达的时刻（ISO）；只有 reasoning 块打点，用于展示"这一块想了多久" */
  startedAt?: string;
  /** 该块**最后一条增量**到达的时刻（ISO）；同义：块结束于此刻（切类型 / 步结束 / 中断） */
  finishedAt?: string;
}

/**
 * 追加一段增量：同类型**续写末块**、类型切换**起新块**（次序的唯一定义处，产出侧与展示侧共用）。
 * 思考块顺带打上首末增量时刻：服务端与客户端调的是同一函数，刷新前后同源；正文块不打点。
 * 空增量由调用方挡掉（解析器只对非空增量回调）。
 */
export function appendModelOutputDelta(
  blocks: ModelOutputBlock[],
  type: ModelOutputBlock['type'],
  delta: string,
  now: number = Date.now(),
): void {
  const last = blocks[blocks.length - 1];
  if (last && last.type === type) {
    last.text += delta;
    if (type === 'reasoning') last.finishedAt = new Date(now).toISOString();
    return;
  }
  const block: ModelOutputBlock = { type, text: delta };
  if (type === 'reasoning') {
    const at = new Date(now).toISOString();
    block.startedAt = at;
    block.finishedAt = at;
  }
  blocks.push(block);
}

/**
 * 块里的**可见文本**（只取 `text` 块，按序拼接）
 *
 * 要发出去的 `content` 由它派生 —— 不另养一份字符串当第二个真源（漂了就是「刷新后与流式
 * 看到的不是同一句话」）。思考块永不参与：它不进回答正文、也不回灌给模型。
 */
export function modelOutputText(blocks: readonly ModelOutputBlock[]): string {
  return blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}
