import type { LoopMessage, LoopToolCall } from '@/agent/loop/agentLoop';
import type { ModelOutputBlock } from '@/agent/loop/modelOutput';
import { MODEL_STEP_TEXT_SEPARATOR, compareStepOrder, type AgentStepEvent } from '@/agent/events/steps';
// 拼接原语与它的 `plugin` 名**唯一定义处**在 `lib/agent/common/prompt/prompt.ts`：
// 写侧（免费结算与自费两条入口）与装配侧（本文件的 `toLoopMessages`）都要用 ——
// 共享纯函数只能待在两者共同的 `common/`，不许下沉到任一条钱路（见 eslint 的 common 依赖规则）。
import { composeTurnUserMessage, TURN_CONTEXT_PLUGIN } from '@/agent/prompt/prompt';
import {
  COMPACTION_SUMMARY_PLUGIN,
  wrapCompactionSummary,
} from '@/agent/prompt/compactionSummaryEnvelope';
import { wrapTurnContextPayload } from '@/agent/prompt/turnContextEnvelope';
import { wrapToolResultPayload } from '@/agent/prompt/toolResultEnvelope';
import { TURN_LIVENESS_TIMEOUT_MS } from '@/agent/upstream/requestWallClock';
import type { ProjectedTurnReason } from '@/agent/events/turnOutcome';
import {
  isSurfaceEventType,
  type EventContentBlock,
  type EventMessage,
  type EventSelection,
  type EventUsage,
  type SessionEvent,
  type TurnBlockedReason,
} from '@/agent/events/sessionEvents';

/**
 * 会话事件日志的**纯投影**（🌐 浏览器 + 服务端共用）
 *
 * 【它是什么】把 `AskSessionEvent` 的行集折叠成四个读模型（07 §6）：
 * - `messages`：当前 surface 的消息序列（**送给装配**，也喂用量估算）
 * - `turns`：每轮（气泡 / 引用行 / 用量徽标 / 历史列表 / 后台审计）
 * - `steps`：每步轨迹（轨迹面板）
 * - `usage`：累计 token 与每轮费用（用量环 / 后台）
 *
 * 加上 `notices`（`app/notice`，界面提示行）与 `title`（`session/title`）。
 *
 * 【为什么界面也从这里投影】日志是唯一真源：装配与界面读同一份事实，才不会有
 * 「环上显示 8k、成本面板显示 7.8k」这类两个来源的问题（07 §6 的覆盖表逐行点名了对应关系）。
 *
 * 【本模块的边界】与 `lib/agent/common/` 其余模块一致：**不 import prisma / next/server / DOM**，
 * 不读时钟、不发请求、不算钱（费用按价格表现算，那是调用方的事）。纯函数 ⇒
 * 客户端、服务端、后台审计共用同一份规则。
 *
 * 【为什么顺序按「活动列表的位置」而不是 `seq`】`replace` 会把新节点插到**锚点**（`startSeq`）原来的位置，
 * 而替换行本身的 `seq` 更大 —— 输出顺序只能由活动列表的位置决定（压缩还没开工，但折叠规则先立好）。
 */

/** 一轮的投影 */
export interface ProjectedTurn {
  /** 轮号（`turn/start` 的 `turn`） */
  turn: number;
  /** 本轮的提问文本（能流出来的那份；注入上下文不在其中） */
  question: string;
  /** 该轮提问消息的 ID（`user/message` 的 `data.message.id`）；拿不到即 null */
  questionMessageId: string | null;
  /** 本轮最终回答的正文（各模型步的 text 块按步序拼接） */
  answer: string;
  /** 本轮最后一条回答的消息 ID；拿不到即 null */
  answerMessageId: string | null;
  /**
   * 这一轮怎么结束的。**冷读**时没有 `turn/end` 就还要看时间：写者与读者都在服务端，
   * 「没有结束行」既可能是还在跑、也可能是进程死了 —— 过 `TURN_LIVENESS_TIMEOUT_MS`
   * （墙钟上限 + 收尾余量）判 `interrupted`，没过线判 `running`（§4.5 的确定性收口）。
   */
  reason: ProjectedTurnReason;
  errorCode: string | null;
  /** 本轮最后的用量（模型只报一次就取那一次；多步则相加） */
  usage: EventUsage | null;
  selection: EventSelection | null;
  model: string | null;
  provider: string | null;
  /** 轮内最后一条事件的时刻（排序 / 展示用） */
  startedAt: number;
  finishedAt: number | null;
}

/**
 * 一步的投影 = **界面那个共享的轨迹形状**（`AgentStepEvent`，两路共用）
 *
 * 不再另立一套「投影专用步骤形状」：界面、后台审计、导出读的都是同一份，
 * 两套形状意味着两处翻译与两处漂移（这正是本仓反复踩过的坑）。
 */
export type ProjectedStep = AgentStepEvent;

/** 一条界面提示（`app/notice`） */
export interface ProjectedNotice {
  id: string;
  seq: number;
  time: number;
  text: string;
}

/**
 * 一轮**没开起来**的记账（`app/turn-blocked`，见 07 §3.2）
 *
 * 【为什么不在 `turns` 里】它没有 `turn/start`，而 `projectTurns` 对「找不到 `turn/start` 的组」
 * 是**整组丢弃** —— 所以这条事实必须另有一路读出来，否则刷新后什么都看不到（而这正是它存在的理由：
 * `turn/start` 与提问都没落库时，日志里只剩下一堆没有边界的轮内行）。
 */
export interface ProjectedBlockedTurn {
  id: string;
  seq: number;
  time: number;
  turn: number;
  reason: TurnBlockedReason;
  /** 细码（体积类拒绝码等）；没有就是 null */
  errorCode: string | null;
}

/** 累计用量（口径与现有展示一致：只把「模型报过的数」相加，不做推算） */
export interface ProjectedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface SessionProjection {
  /** 当前 surface 的消息序列（**送装配与用量估算的那一份**） */
  messages: EventMessage[];
  /** 非 `null` = 工具链不平衡、已按轮降级（原因进埋点；界面不必展示） */
  degraded: string | null;
  turns: ProjectedTurn[];
  steps: ProjectedStep[]; // 轨迹面板
  notices: ProjectedNotice[];
  /** 没开起来的轮（`app/turn-blocked`）：它们不在 `turns` 里，但没有它们就读不出「这一轮为什么没开起来」 */
  blockedTurns: ProjectedBlockedTurn[];
  usage: ProjectedUsage;
  title: string | null;
}

/** 折叠后的一行 active surface 节点（带原始行：摘要按轮切、裁剪取坐标，消息只是它的可读正文） */
export interface SurfaceNode {
  event: SessionEvent;
  message: EventMessage;
}

/**
 * 折叠 surface：`append` 追加；`replace` 先按 `sourceEventSeqs` 摘节点、再插到 `startSeq` 之前。
 * 插入位置依次取：`startSeq` 指向的 active 节点 → 最早被摘节点 → 末尾（旧行锚点 0 走第二档）。
 */
export function foldSurfaceNodes(events: readonly SessionEvent[]): SurfaceNode[] {
  const active: SurfaceNode[] = [];

  for (const event of events) {
    if (!isSurfaceEventType(event.type)) continue; // ① log-only 行不产生消息
    const message = readEventMessage(event); // ② data 里没有 message 就跳过
    if (!message) continue;

    const op = event.surfaceOp;
    // ③ append（含缺省）→ 尾部追加
    if (!op || op.op === 'append') {
      active.push({ event, message });
      continue;
    }

    const shadowed = new Set(event.sourceEventSeqs ?? []);
    const anchorIndex =
      op.startSeq > 0
        ? active.findIndex((node) => node.event.seq === op.startSeq)
        : -1;
    const insertIndex = anchorIndex >= 0 ? anchorIndex : active.findIndex((node) => shadowed.has(node.event.seq));
    const kept = active.filter((node) => !shadowed.has(node.event.seq)); // ④ 摘掉被遮蔽的

    // 插入位置换算成「摘除后」的下标：数一遍插入点之前有多少节点幸存
    let insertAt = kept.length;
    if (insertIndex >= 0) {
      insertAt = 0;
      for (let index = 0; index < insertIndex; index += 1) {
        if (!shadowed.has(active[index].event.seq)) insertAt += 1;
      }
    }
    kept.splice(insertAt, 0, { event, message }); // ⑤ 插到锚点位置

    active.length = 0;
    active.push(...kept);
  }

  return active;
}

/** 折叠 surface → 消息序列（装配与用量估算吃的那一份） */
export function foldSurface(events: readonly SessionEvent[]): EventMessage[] {
  return foldSurfaceNodes(events).map((node) => node.message);
}

/**
 * 配对校验：带 `tool-call` 块的消息必须配齐对应的 `tool-result` 块（dsh 的 `toolPairingBalanced`）
 *
 * 【为什么必须有】缺一条工具结果的上游请求会被直接拒（400），而且**下一轮装配**才暴露 ——
 * 那时已经过了好几轮，排查要回翻历史。所以装配前先自查：不平衡就降级（丢掉那一轮的工具链），
 * 而不是把请求发出去撞 400。
 *
 * 返回值：`null` = 平衡；否则是一句人能读懂的原因（进埋点与日志）。
 */
export function findUnbalancedToolCall(messages: readonly EventMessage[]): string | null {
  let pending = new Set<string>();

  for (const message of messages) {
    // 先结算本条携带的工具结果（承载工具结果的是 user 角色消息，内容块里带 toolCallId）
    for (const id of readToolResultIds(message.content)) {
      if (!pending.has(id)) return `工具结果找不到对应的 tool-call：${id}`;
      pending.delete(id);
    }

    // 遇到 assistant：登记它发起的 tool-call
    if (message.role === 'assistant') {
      if (pending.size > 0) return `assistant 之前还有未配对的 tool-call：${[...pending].join(', ')}`;
      pending = new Set(readToolCallIds(message.content));
      continue;
    }

    // 一条没有携带工具结果的 user 消息（即新的一轮提问）出现时，上一批调用必须已经配平
    if (message.role === 'user' && readToolResultIds(message.content).length === 0 && pending.size > 0) {
      return `未配对的 tool-call：${[...pending].join(', ')}`;
    }
  }

  return pending.size > 0 ? `末尾有未配对的 tool-call：${[...pending].join(', ')}` : null;
}

/** 折叠 + 配对校验：不平衡时**按轮**丢弃工具链，只保留该轮的「提问」与「最终回答」 */
export function projectMessages(events: readonly SessionEvent[]): {
  messages: EventMessage[];
  degraded: string | null;
} {
  const messages = foldSurface(events);
  const unbalanced = findUnbalancedToolCall(messages);
  if (unbalanced === null) return { messages, degraded: null };
  return { messages: dropUnbalancedTurns(events), degraded: unbalanced };
}

/**
 * 按轮丢掉不平衡的工具链，只保留该轮的「提问」与「最终回答」
 *
 * 【为什么按轮而不是按条】丢掉一条工具结果会让它所属的那一轮残缺，而模型上下文里那一轮本来有内容。
 * 降到「提问 + 最终回答」是**确定性**的：同样的行集必然投影出同样的内容，因此只造成**一次性**前缀失效。
 */
export function dropUnbalancedTurns(events: readonly SessionEvent[]): EventMessage[] {
  const turnGroups = groupByTurn(events);
  const unbalancedTurns = new Set<number>();
  const finalAnswerSeqByTurn = new Map<number, number>();

  for (const [turn, turnEvents] of turnGroups) {
    if (findUnbalancedToolCall(foldSurface(turnEvents)) !== null) unbalancedTurns.add(turn);
    const lastAssistant = turnEvents.filter((event) => event.type === 'assistant/message').at(-1);
    if (lastAssistant) finalAnswerSeqByTurn.set(turn, lastAssistant.seq);
  }

  if (unbalancedTurns.size === 0) return foldSurface(events);

  const retainedIds = new Set<string>();
  for (const event of events) {
    // 不参与分轮的行（会话级事件）与平衡轮的行：原样保留
    if (event.turn === null || !unbalancedTurns.has(event.turn)) retainedIds.add(event.id);
    // ⚠️ **提示词永不丢**：它是装配的头节点，丢掉它整段前缀都会变（不止那一轮）
    else if (event.type === 'system/message') retainedIds.add(event.id);
    // 该轮的提问（注入的上下文不在此列）
    else if (event.type === 'user/message' && isUserQuestion(event)) retainedIds.add(event.id);
    // 该轮的最终回答（该轮最后一条 assistant）
    else if (event.type === 'assistant/message' && finalAnswerSeqByTurn.get(event.turn) === event.seq) {
      retainedIds.add(event.id);
    }
    // log-only 行不参与装配，保留（它们只影响轨迹与审计）
    else if (event.surfaceOp === null) retainedIds.add(event.id);
  }

  const retainedSeqs = new Set(events.filter((event) => retainedIds.has(event.id)).map((event) => event.seq));
  return foldSurface(
    events.filter((event) => {
      if (retainedIds.has(event.id)) return true;
      // 替换行：只有它替换的原行还在时才保留 —— 否则摘要会掉到末尾，变成一条孤立消息
      return event.surfaceOp?.op === 'replace' && (event.sourceEventSeqs ?? []).some((seq) => retainedSeqs.has(seq));
    }),
  );
}

/**
 * 将数据库的原始日志列投影为界面需要的格式（四个读模型 + 提示行 + 标题）
 *
 * `now` 只喂「未完成轮」的收口判据（§4.5）；缺省取当前时刻。⚠️ 它必须覆盖界面的全部读点（07 §6）。
 */
export function projectSession(
  events: readonly SessionEvent[],
  options: { now?: number } = {},
): SessionProjection {
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  const { messages, degraded } = projectMessages(ordered);

  return {
    messages,
    degraded,
    turns: projectTurns(ordered, options.now ?? Date.now()),
    steps: projectSteps(ordered),
    notices: ordered
      .filter((event) => event.type === 'app/notice')
      .map((event) => ({
        id: event.id,
        seq: event.seq,
        time: event.time,
        text: (event.data as { text: string }).text,
      })),
    blockedTurns: ordered
      .filter((event) => event.type === 'app/turn-blocked')
      .map((event) => {
        const data = event.data as { turn: number; reason: TurnBlockedReason; errorCode?: string };
        return {
          id: event.id,
          seq: event.seq,
          time: event.time,
          turn: data.turn,
          reason: data.reason,
          errorCode: data.errorCode ?? null,
        };
      }),
    usage: projectUsage(ordered),
    title: projectTitle(ordered),
  };
}

// ─────────────────────────────────────────────────────────────
// 分层：给循环的消息形状（**中立块直译**，不按 wire 协议字段解析）
// ─────────────────────────────────────────────────────────────

/**
 * 一条 `user/message` 是不是「当轮上下文块」
 *
 * 是则装配时要与紧随其后的提问拼回一条（见 `lib/agent/common/prompt/prompt.ts` 的 `composeTurnUserMessage`）；
 * 其余 plugin 来源的注入（如收尾指令 `ask-loop`）**不参与拼接** —— 它在线上本来就是独立的一条。
 */
function isTurnContextMessage(message: EventMessage): boolean {
  const source = message.source as { kind?: string; plugin?: string };
  return source.kind === 'plugin' && source.plugin === TURN_CONTEXT_PLUGIN;
}

/**
 * 中立消息 → 循环内部消息
 * 【为什么是直译】存的是中立形态（内容块），所以这里只做「块 → 字段」的映射，
 */
export function toLoopMessages(messages: readonly EventMessage[], turnContextDelimiterSeed: string): LoopMessage[] {
  const loopMessages: LoopMessage[] = [];

  /**
   * `toolCallId → 工具名`
   *
   * ⚠️ **工具名在发起调用的那条 assistant 消息里**（`tool-call` 块），而工具结果在**后来**那条
   * user 消息里 —— 两处隔着一轮，所以必须先扫一遍建表。此前这里把 `name` 写死成空串，
   * 后果不是「少个字段」：`toWireMessage` 会照它生成 `name: ''`，于是**下一轮装配出的字节与当初
   * 发出去的不一致**（前缀缓存从工具消息处断开）。2026-09-21 由探针的逐字节断言抓到。
   */
  const toolNamesByCallId = new Map<string, string>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'tool-call') toolNamesByCallId.set(block.id, block.name);
    }
  }

  /**
   * 当轮上下文块（`ask-turn-context`）的文本，等着与紧随其后的提问**拼回一条**
   *
   * 存储上它们是两条事件，线上是同一条消息 —— 见 `composeTurnUserMessage`。
   */
  let pendingTurnContext: string | null = null;
  /** 块没等到提问（残缺数据 / 未来形态）：**原样作为独立消息发出去，不丢字节** */
  const flushPendingTurnContext = (): void => {
    if (pendingTurnContext === null) return;
    loopMessages.push({ role: 'user', content: pendingTurnContext });
    pendingTurnContext = null;
  };

  for (const message of messages) {
    if (message.role === 'system') continue;

    // 摘要节点：库里是裸纪要，这里现封；**不与提问拼接**（它不是当轮上下文）
    if (
      message.role === 'user' &&
      message.source.kind === 'plugin' &&
      message.source.plugin === COMPACTION_SUMMARY_PLUGIN
    ) {
      flushPendingTurnContext();
      loopMessages.push({
        role: 'user',
        content: wrapCompactionSummary(blocksToText(message.content), { messageId: message.id }),
      });
      continue;
    }

    // 当轮上下文块：与紧随其后的提问拼回一条
    if (message.role === 'user' && isTurnContextMessage(message)) {
      flushPendingTurnContext();
      // 库里存的是**载荷原文**：线上那份在这里现封（与在线装配同一个入口，字节才对得上）
      pendingTurnContext = wrapTurnContextPayload(blocksToText(message.content), turnContextDelimiterSeed);
      continue;
    }

    const text = blocksToText(message.content);

    if (message.role === 'assistant') {
      flushPendingTurnContext();
      const toolCalls: LoopToolCall[] = [];
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue;
        toolCalls.push(toLoopToolCall(block));
      }
      // 正文为空、又没有工具调用 = 中断在那一步的思考上：它没有字节意义，发出去只会让上游
      // 收到一条空 assistant 消息。跳过它，装配的字节与「从前这条回答不落库」时完全一致。
      if (!text && toolCalls.length === 0) continue;
      loopMessages.push({ role: 'assistant', content: text, toolCalls });
      continue;
    }

    // user 角色：可能是真提问，也可能是承载工具结果的那条（`tool-result` 块）
    const toolResults = message.content.filter(
      (block): block is Extract<EventContentBlock, { type: 'tool-result' }> => block.type === 'tool-result',
    );
    if (toolResults.length > 0) {
      // 工具结果不是提问：块留给下一条真提问（或末尾兜底），这里先收掉
      flushPendingTurnContext();
      for (const result of toolResults) {
        loopMessages.push({
          role: 'tool',
          toolCallId: result.toolCallId,
          name: toolNamesByCallId.get(result.toolCallId) ?? '',
          // 库里存的是**载荷原文 + 脚注**两栏：线上那份在这里现封（与在线装配同一处规则，字节才对得上）
          content: wrapToolResultPayload(blocksToText(result.content), {
            delimiterSeed: result.toolCallId,
            footnote: result.footnote,
          }),
        });
      }
      continue;
    }

    // user的提问
    const visibleText = message.content
      .filter((block) => block.type === 'text')
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
    if (!visibleText) continue;

    if (pendingTurnContext !== null) {
      loopMessages.push({ role: 'user', content: composeTurnUserMessage(pendingTurnContext, visibleText) });
      pendingTurnContext = null;
      continue;
    }
    loopMessages.push({ role: 'user', content: visibleText });
  }

  // 末尾兜底：块后面没有提问（例如那一轮写到一半就断了）
  flushPendingTurnContext();

  return loopMessages;
}

/**
 * 内容块里的 `tool-call` → 循环内部的调用形状
 *
 * `arguments` 是**原始 JSON 串**（模型产出的字节，历史里必须原样保留）：发请求时上游只认字符串，
 * 所以 `rawArguments` 才是关键；解析结果同时留着，给需要结构化参数的代码用。
 * 解析失败**如实记进 `parseError`**，不静默丢弃。
 */
function toLoopToolCall(block: { id: string; name: string; arguments: string }): LoopToolCall {
  try {
    const parsed: unknown = JSON.parse(block.arguments);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        id: block.id,
        name: block.name,
        arguments: parsed as Record<string, unknown>,
        rawArguments: block.arguments,
        parseError: null,
      };
    }
    return {
      id: block.id,
      name: block.name,
      arguments: null,
      rawArguments: block.arguments,
      parseError: '参数不是 JSON 对象',
    };
  } catch {
    return {
      id: block.id,
      name: block.name,
      arguments: null,
      rawArguments: block.arguments,
      parseError: '参数不是合法 JSON',
    };
  }
}

/** 把内容块里的**可见文本**拼起来
 *
 * ⚠️ **只取 `text` 块**：`reasoning` 是过程记录，绝不回灌给模型（上游要求后续请求的
 * `assistant` 消息不带它）。工具调用 / 工具结果块也不参与拼接 —— 它们各有自己的协议字段。
 *
 * ⚠️ **块间不加分隔符**：`text` 块是同一股正文流被思考块打断后的连续段，**拼接结果必须是
 * 模型当初吐出来的那串字节** —— 插一个 `\n\n` 就会改掉发给模型的内容（前缀缓存整段作废）
 * 并让界面上的正文多出换行。从前一条消息最多一个 text 块，这个分隔符是惰性的；交错出现后
 * 就成了 bug（2026-10-09 由 `probe-session-projection.mts` 的交错用例抓到）。
 */
function blocksToText(blocks: readonly EventContentBlock[]): string {
  return blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .filter((text) => text.length > 0)
    .join('');
}

// 安全返回event.data.message
function readEventMessage(event: SessionEvent): EventMessage | null {
  const data = event.data as { message?: unknown };
  const message = data?.message as EventMessage | undefined;
  if (!message || typeof message !== 'object') return null;
  if (!Array.isArray(message.content)) return null;
  return message;
}

function readToolCallIds(blocks: readonly EventContentBlock[]): string[] {
  return blocks
    .filter((block) => block.type === 'tool-call')
    .map((block) => (block.type === 'tool-call' ? block.id : ''));
}

function readToolResultIds(blocks: readonly EventContentBlock[]): string[] {
  return blocks
    .filter((block) => block.type === 'tool-result')
    .map((block) => (block.type === 'tool-result' ? block.toolCallId : ''));
}

/** 一条 `user/message` 是不是「真人提问」（而不是循环注入的上下文） */
function isUserQuestion(event: SessionEvent): boolean {
  const message = readEventMessage(event);
  return message?.source.kind === 'user';
}

// 按轮次分组
function groupByTurn(events: readonly SessionEvent[]): Map<number, SessionEvent[]> {
  const groups = new Map<number, SessionEvent[]>();
  for (const event of events) {
    if (event.turn === null) continue;
    const group = groups.get(event.turn) ?? [];
    group.push(event);
    groups.set(event.turn, group);
  }
  return groups;
}

// 投影轮次，拍平成一个对象
function projectTurns(events: readonly SessionEvent[], now: number): ProjectedTurn[] {
  const turns: ProjectedTurn[] = [];

  // groupByTurn 把所有行按 turn 分组，然后按 turn 号升序遍历
  for (const [turn, turnEvents] of [...groupByTurn(events)].sort((left, right) => left[0] - right[0])) {
    // ① 找到轮次开始行；**找不到就整组丢弃** ⇒ `turns` 里每一轮都开过，渲染侧不需要「该不该画」的判据
    const start = turnEvents.find((event) => event.type === 'turn/start');
    if (!start) continue;

    const end = turnEvents.find((event) => event.type === 'turn/end'); // ② 找到轮次结束行
    const endReason = (end?.data as { reason?: ProjectedTurn['reason'] } | undefined)?.reason ?? null;

    // 用户提问：source.kind === 'user'
    const questionEvent = turnEvents.find((event) => event.type === 'user/message' && isUserQuestion(event));

    // 所有 assistant 消息（多步会有多条）
    const assistantEvents = turnEvents.filter((event) => event.type === 'assistant/message');

    let usage: EventUsage | null = null;
    for (const event of assistantEvents) {
      const eventUsage = (event.data as { usage?: EventUsage }).usage;
      if (!eventUsage) continue;
      // 累加本轮每次模型调用的用量（`reasoningTokens` 可选，需判空）。
      // 用户正文与工具结果不是独立用量：它们作为下次调用的 prompt 已计入 `inputTokens`。
      usage = usage
        ? {
            inputTokens: usage.inputTokens + eventUsage.inputTokens,
            outputTokens: usage.outputTokens + eventUsage.outputTokens,
            totalTokens: usage.totalTokens + eventUsage.totalTokens,
            cacheReadTokens: usage.cacheReadTokens + eventUsage.cacheReadTokens,
            reasoningTokens: (usage.reasoningTokens ?? 0) + (eventUsage.reasoningTokens ?? 0),
          }
        : { ...eventUsage };
    }

    // 摘要调用的用量记在审计行上（不在 assistant 消息里）：不并进来，这一轮的花费会少算。
    // 失败 / 中断的尝试也并 —— 钱已经花了，只是纪要没生效
    for (const event of turnEvents) {
      const extra = readSummaryUsage(event);
      if (!extra) continue;
      usage = usage
        ? {
            inputTokens: usage.inputTokens + extra.inputTokens,
            outputTokens: usage.outputTokens + extra.outputTokens,
            totalTokens: usage.totalTokens + extra.inputTokens + extra.outputTokens,
            cacheReadTokens: usage.cacheReadTokens + extra.cacheReadTokens,
            reasoningTokens: (usage.reasoningTokens ?? 0) + (extra.reasoningTokens ?? 0),
            ...(usage.estimated || extra.estimated ? { estimated: true as const } : {}),
          }
        : {
            inputTokens: extra.inputTokens,
            outputTokens: extra.outputTokens,
            totalTokens: extra.inputTokens + extra.outputTokens,
            cacheReadTokens: extra.cacheReadTokens,
            reasoningTokens: extra.reasoningTokens ?? 0,
            ...(extra.estimated ? { estimated: true as const } : {}),
          };
    }

    const lastAssistant = assistantEvents.at(-1);
    const selection = (questionEvent?.data as { selection?: EventSelection } | undefined)?.selection ?? null;
    const modelSource = lastAssistant
      ? (readEventMessage(lastAssistant)?.source as { provider?: string; model?: string } | undefined)
      : undefined;
    const errorCode = readTurnErrorCode(turnEvents);

    turns.push({
      turn,
      // 提问就是**提问那条事件自己的正文**：上下文块与防注入信封是**同轮的另一条**
      // `user/message`（`source.kind === 'plugin'`，见 `TURN_CONTEXT_PLUGIN`），不在这条里 ——
      // 所以不需要任何「展示用副本」。（曾经的 `data.question` 副本已随 08 选区独立事件删除，
      // 全仓已无写入方，这里也不再读它。）
      question: questionEvent ? blocksToText(readEventMessage(questionEvent)?.content ?? []) : '',
      questionMessageId: questionEvent ? (readEventMessage(questionEvent)?.id ?? null) : null,
      // 聚合了本轮ai的所有回答，用于会话列表卡片的预览+历史搜索的匹配
      answer: assistantEvents
        .map((event) => blocksToText(readEventMessage(event)?.content ?? []))
        .filter((text) => text.length > 0)
        .join(MODEL_STEP_TEXT_SEPARATOR),
      answerMessageId: lastAssistant ? (readEventMessage(lastAssistant)?.id ?? null) : null,
      // 有结束行就照抄；没有就看是否过线 —— 过线 = 写者不可能还活着（§4.5）
      reason: endReason ?? (now - start.time > TURN_LIVENESS_TIMEOUT_MS ? 'interrupted' : 'running'),
      errorCode,
      usage,
      selection,
      model: modelSource?.model ?? null,
      provider: modelSource?.provider ?? null,
      startedAt: start.time,
      finishedAt: end?.time ?? null,
    });
  }

  return turns;
}

/** 摘要调用的用量（成功行与失败/中断行共用同一形状；没有调用的尝试没有这项） */
type SummaryUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens?: number;
  estimated?: true;
};

/** 从压缩审计行取那次调用的用量：`summary` 是成功、`end` 是失败/中断（失败也照样花钱） */
function readSummaryUsage(event: SessionEvent): SummaryUsage | null {
  if (event.type !== 'compaction/summary' && event.type !== 'compaction/end') return null;
  return (event.data as { summaryUsage?: SummaryUsage }).summaryUsage ?? null;
}

/** 一条 `tool-result` 内容块（工具步的结果载荷就是从它取的） */
type ToolResultBlock = Extract<EventContentBlock, { type: 'tool-result' }>;

/** `tool/call` 的索引条目 —— 形状即原先 `findToolCallById` 的返回值 */
interface ToolCallIndexEntry {
  callId: string;
  name: string;
  arguments: string;
  turn: number;
  step: number;
}

/** `buildStepIndexes` 的产出：投影一步所需的全部查表 */
interface StepIndexes {
  /** 坐标 → 该步的 `step/end` 事件 */
  endEventByCoordinates: Map<string, SessionEvent>;
  /** 坐标 → 该步的 `assistant/message` 事件 */
  assistantEventByCoordinates: Map<string, SessionEvent>;
  /** `callId` → `tool/call` 记录（**键不是坐标**，见构建处注释） */
  toolCallByCallId: Map<string, ToolCallIndexEntry>;
  /** 轮 → 该轮提问的消息 ID（轨迹靠它锚到气泡上，与提问那条 `user/message` 的 `message.id` 同值） */
  questionIdByTurn: Map<number, string>;
}

/**
 * 给步骤投影建索引（一次遍历，避免每步全表扫）
 *
 * ⚠️ 坐标键的两张表值类型相同（都是 `SessionEvent`），另有一张的键根本不是坐标：
 * - `endEventByCoordinates`：坐标 → `step/end` 事件
 * - `assistantEventByCoordinates`：坐标 → `assistant/message` 事件
 * - `toolCallByCallId`：**键不是坐标** —— 调用 ID → `tool/call` 记录（2026-09-27 起它的坐标
 *   与结果行**同号**：都是发起这次调用的模型步；即便如此也不能按坐标建表 ——
 *   一次模型调用可以并列多个工具调用，坐标会撞在一起，后到者会静默盖掉先到者）
 *
 * ⚠️ 覆盖规则：两张坐标表都用纯 `set`（同坐标多条时**后者胜**）。
 *   要合并这些表，先逐字段确认各自的规则。
 */
function buildStepIndexes(events: readonly SessionEvent[]): StepIndexes {
  const endEventByCoordinates = new Map<string, SessionEvent>();
  const assistantEventByCoordinates = new Map<string, SessionEvent>();
  const toolCallByCallId = new Map<string, ToolCallIndexEntry>();
  const questionIdByTurn = new Map<number, string>();

  for (const event of events) {
    // 分支 A：用户提问 → 记「轮号 → 提问消息 ID」
    if (event.type === 'user/message' && isUserQuestion(event)) {
      const messageId = readEventMessage(event)?.id;
      if (event.turn !== null && messageId) questionIdByTurn.set(event.turn, messageId);
    }

    // 分支 B：旧 `events.find` 的替身。⚠️ 它**必须待在下面的坐标闸门之前** ——
    // 旧实现匹配用的是事件 `data` 里的 `callId`，与派生列无关；而读取层对派生列的态度
    // 是「非法 / 缺失即置 null，**但不丢行**」（`sessionEvents.ts:492`）。挪到闸门之后，这类退化行
    // 会被静默丢掉，行为就不再等价。

    // 工具派发记录：键必须是 `callId` —— 一次模型调用可以并列多个调用，坐标会撞在一起。
    // ⚠️ 工具**结果**不在这里建索引：块要靠 `callId` 与派发记录配对（`projectSteps` 里一趟做完，
    //    它还得知道那一行落在哪一个模型步的括号里 —— 那是行序信息，索引表表达不了）。
    if (event.type === 'tool/call') {
      const data = event.data as { callId: string; name: string; arguments: string; turn: number; step: number };
      if (!toolCallByCallId.has(data.callId)) {
        toolCallByCallId.set(data.callId, {
          callId: data.callId,
          name: data.name,
          arguments: data.arguments,
          turn: data.turn,
          step: data.step,
        });
      }
    }

    // 闸门：没有完整坐标 (turn, step) 的事件，后面没法挂到步骤上，直接放过
    if (event.turn === null || event.step === null) continue;

    // 分支 C：坐标键的两类事件（覆盖规则不统一，见 `buildStepIndexes` 的注释）
    const key = coordinateKey(event.turn, event.step); // 返回`${turn}:${step}`
    if (event.type === 'step/end') endEventByCoordinates.set(key, event);
    // 这里一个step中只有一个assistant/message事件，所以可以直接用map映射过去，后续如果一个step有多个assistant/message事件时需要调整
    if (event.type === 'assistant/message') assistantEventByCoordinates.set(key, event);
  }

  return {
    endEventByCoordinates,
    assistantEventByCoordinates,
    toolCallByCallId,
    questionIdByTurn,
  };
}

/**
 * 投影**一步的轨迹**（供界面按时序交错渲染）
 *
 * 【形状】一条轨迹 = 一次**模型调用**（`step/start`…`step/end`），它请求的工具执行
 * **不占新步号**，而是作为 `AgentStepEvent.kind = 'tool'` 的条目挂在**同一步**里 ——
 * 靠 `AgentStepEvent.orderInStep` 排序（模型产出恒为 0、工具块 1..k）。
 *
 * 【工具块从哪来】`tool/call`（派发记录：名字、入参、时刻）与 `tool/result`（结果、失败码、时刻）
 * 按 `callId` 配对重建。归属靠**行序**：一个工具行属于它前面最近的那条 `step/start`，
 * 不查坐标（工具行携带的 `step` 是发起它的模型步，但行序已经足够）。
 */
function projectSteps(events: readonly SessionEvent[]): ProjectedStep[] {
  const indexes = buildStepIndexes(events);
  const steps: ProjectedStep[] = [];
  /** 当前所属的模型步（工具块的父步），随 `step/start` 行推进 */
  let owningModelStep: { id: string; stepIndex: number; turn: number } | null = null;
  /** 工具块草稿：`callId` → 已见到的派发记录与结果（缺 `callId` 的行用行号当身份） */
  const toolDrafts = new Map<string, ToolEntryDraft>();

  events.forEach((event, rowIndex) => {
    if (event.type === 'step/start') {
      const data = event.data as { step: number };
      owningModelStep = { id: event.id, stepIndex: data.step, turn: event.turn ?? 0 };
      steps.push(projectStep(event, indexes));
      return;
    }

    if (!owningModelStep) return;
    const owner = owningModelStep;

    if (event.type === 'tool/call') {
      const data = event.data as { callId: string; name: string; arguments: string };
      const existing = toolDrafts.get(data.callId);
      if (existing) {
        existing.name = data.name;
        existing.arguments = data.arguments;
        return;
      }
      toolDrafts.set(data.callId, {
        id: event.id,
        rowIndex,
        ownerStepId: owner.id,
        ownerStepIndex: owner.stepIndex,
        ownerTurn: owner.turn,
        name: data.name,
        arguments: data.arguments,
        startedAtMs: event.time,
        result: null,
      });
      return;
    }

    if (event.type !== 'tool/result') return;
    // 替换行只进模型上下文：轨迹继续显示原行（原行仍在库里，且未进模型上下文）
    if (event.surfaceOp?.op === 'replace') return;
    const block =
      readEventMessage(event)?.content.find((item): item is ToolResultBlock => item.type === 'tool-result') ?? null;
    const callId = block?.toolCallId ?? `row:${rowIndex}`;
    const result = { block, code: readToolErrorCode(event), time: event.time };
    const existing = toolDrafts.get(callId);
    if (existing) {
      existing.result = result;
      return;
    }
    // 只有结果、没有派发记录（旧日志 / 派发行掉队）：名与入参只能留空，但结果照给
    toolDrafts.set(callId, {
      id: event.id,
      rowIndex,
      ownerStepId: owner.id,
      ownerStepIndex: owner.stepIndex,
      ownerTurn: owner.turn,
      name: null,
      arguments: null,
      startedAtMs: event.time,
      result,
    });
  });

  for (const draft of toolDrafts.values()) steps.push(projectToolStep(draft, indexes));

  return steps.sort(compareStepOrder);
}

/** 工具块草稿：派发记录与结果行按 `callId` 合并进来（见 `projectSteps`） */
interface ToolEntryDraft {
  /** 轨迹 ID：取创建它的那一行的 ID（同一个调用在两次投影之间保持稳定） */
  id: string;
  /** 创建行在事件流里的位置 —— 排序用（见 `AgentStepEvent.orderInStep`） */
  rowIndex: number;
  /** 所属模型步：坐标就是它的步号 */
  ownerStepId: string;
  ownerStepIndex: number;
  ownerTurn: number;
  name: string | null;
  arguments: string | null;
  /** 派发时刻（毫秒） */
  startedAtMs: number;
  /** 结果行；null = **派发过、没结算**（崩溃或掉队 ⇒ 界面显示运行中） */
  result: { block: ToolResultBlock | null; code: string | null; time: number } | null;
}

/** 投影一个工具块（挂在发起它的那一步里，见 `projectSteps`） */
function projectToolStep(draft: ToolEntryDraft, indexes: StepIndexes): ProjectedStep {
  const block = draft.result?.block ?? null;
  return {
    id: draft.id,
    userMessageId: indexes.questionIdByTurn.get(draft.ownerTurn) ?? '',
    stepIndex: draft.ownerStepIndex,
    orderInStep: draft.rowIndex,
    parentStepId: draft.ownerStepId,
    kind: 'tool',
    status: draft.result ? (block?.isError ? 'error' : 'ok') : 'running',
    toolName: draft.name,
    toolArguments: draft.arguments,
    toolResult: block ? blocksToText(block.content) : null,
    model: null,
    // 工具块没有「模型产出块」：内容块是模型步的形状
    contentBlocks: [],
    latencyMs: draft.result ? Math.max(0, draft.result.time - draft.startedAtMs) : null,
    errorCode: draft.result?.code ?? null,
    startedAt: new Date(draft.startedAtMs).toISOString(),
    finishedAt: draft.result ? new Date(draft.result.time).toISOString() : null,
  };
}

/** `tool/result` 行里的失败分类码（成功行没有 `error` 字段） */
function readToolErrorCode(event: SessionEvent): string | null {
  const error = (event.data as { error?: { code?: unknown } }).error;
  return typeof error?.code === 'string' ? error.code : null;
}

/**
 * 投影一步**模型调用**
 *
 * ⚠️ `event` **必须是 `step/start` 行** —— 只有开始行有资格做锚点。
 */
function projectStep(event: SessionEvent, indexes: StepIndexes): ProjectedStep {
  const data = event.data as { turn: number; step: number };
  const key = coordinateKey(data.turn, data.step);
  // 找到开始行对应的结束行
  const endEvent = indexes.endEventByCoordinates.get(key);
  const endData = endEvent?.data as
    | {
        status: 'ok' | 'error' | 'aborted';
        errorCode: string | null;
      }
    | undefined;
  // 找到开始行对应的模型产出行
  const assistantEvent = indexes.assistantEventByCoordinates.get(key);
  /** 该步那次调用的用量（`assistant/message` 上唯一记它的地方；`step/end` 不带 token） */
  const usage = (assistantEvent?.data as { usage?: EventUsage } | undefined)?.usage;
  // ?? event用于map兜底
  const blocks = readEventMessage(assistantEvent ?? event)?.content ?? [];

  return {
    id: event.id,
    userMessageId: indexes.questionIdByTurn.get(data.turn) ?? '',
    stepIndex: data.step,
    // 模型产出恒为步内第 0 号：它请求的工具块排在它后面
    orderInStep: 0,
    parentStepId: null,
    kind: 'model',
    status: endData?.status ?? 'running',
    toolName: null,
    toolArguments: null,
    toolResult: null,
    model: readModelOf(assistantEvent),
    contentBlocks: toStepContentBlocks(blocks),
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    reasoningTokens: usage?.reasoningTokens ?? null,
    // 起止取**两行的 time 列**（开始 = step/start 行，结束 = step/end 行）；没有结束行就没有结束时刻。
    latencyMs: endEvent ? Math.max(0, endEvent.time - event.time) : null,
    errorCode: endData?.errorCode ?? null,
    startedAt: new Date(event.time).toISOString(),
    finishedAt: endEvent ? new Date(endEvent.time).toISOString() : null,
  };
}

/** 模型步用的模型代号（从该步 assistant 消息的来源里取） */
function readModelOf(event: SessionEvent | undefined): string | null {
  if (!event) return null;
  const source = readEventMessage(event)?.source as { model?: string } | undefined;
  return source?.model ?? null;
}

function coordinateKey(turn: number, step: number): string {
  return `${turn}:${step}`;
}

/**
 * 事件里的内容块 → 步骤轨迹的内容块（只留 `text` / `reasoning`，**保序**）
 *
 * 工具调用块不进这里：轨迹里的工具块由 `tool/call` + `tool/result` 配对重建（见 `projectToolStep`），
 * 它与内容块不共享一条次序轴。
 */
function toStepContentBlocks(blocks: readonly EventContentBlock[]): ModelOutputBlock[] {
  const stepBlocks: ModelOutputBlock[] = [];
  for (const block of blocks) {
    if (block.type === 'text') {
      stepBlocks.push({ type: 'text', text: block.text });
      continue;
    }
    if (block.type === 'reasoning') {
      // 起止时刻是"这一块想了多久"的唯一来源：投影必须原样带出，否则刷新后时间就没了
      stepBlocks.push({
        type: 'reasoning',
        text: block.text,
        ...(block.startedAt ? { startedAt: block.startedAt } : {}),
        ...(block.finishedAt ? { finishedAt: block.finishedAt } : {}),
      });
    }
  }
  return stepBlocks;
}

/**
 * 轮级结论码：**先看 `turn/end`**（它答的就是「这一轮为什么停」），再看这条回答自己的码
 * （`assistant/message.errorCode`：截断 / 内容过滤），最后用各步的码兜底。
 *
 * 【为什么 `turn/end` 排第一（2026-09-27）】护栏的精确原因（`max_total_tokens` /
 * `max_wall_clock` / `consecutive_tool_failures`）**只能**落在那里 —— 护栏是在回答产出
 * **之后**才判定的，而回答行在产出那一刻就已落库；步级那条答的是「某一步怎么回事」，
 * 所以只作最后的兜底。
 */
function readTurnErrorCode(events: readonly SessionEvent[]): string | null {
  let turnEndCode: string | null = null;
  let answerCode: string | null = null;
  let stepCode: string | null = null;
  for (const event of events) {
    // `data` 是全体形状的并集，有些形状根本没有这个键 —— `in` 收窄后再取值
    const code = 'errorCode' in event.data ? event.data.errorCode : null;
    if (typeof code !== 'string') continue;
    if (event.type === 'turn/end') {
      turnEndCode = code;
    } else if (event.type === 'assistant/message') {
      // 一轮可能有多条（多步各一条）：以**最后一条**的结论为准
      answerCode = code;
    } else if (event.type === 'step/end' && stepCode === null) {
      stepCode = code;
    }
  }
  return turnEndCode ?? answerCode ?? stepCode;
}

function projectUsage(events: readonly SessionEvent[]): ProjectedUsage {
  const usage: ProjectedUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };

  for (const event of events) {
    if (event.type === 'assistant/message') {
      const eventUsage = (event.data as { usage?: EventUsage }).usage;
      if (!eventUsage) continue;
      usage.inputTokens += eventUsage.inputTokens;
      usage.outputTokens += eventUsage.outputTokens;
      usage.cacheReadTokens += eventUsage.cacheReadTokens;
      usage.reasoningTokens += eventUsage.reasoningTokens ?? 0;
      usage.totalTokens += eventUsage.totalTokens;
      continue;
    }
    // 摘要调用的用量只落在审计行上：不并进来，详情页与成本面板会比实收少
    const summaryUsage = readSummaryUsage(event);
    if (!summaryUsage) continue;
    usage.inputTokens += summaryUsage.inputTokens;
    usage.outputTokens += summaryUsage.outputTokens;
    usage.cacheReadTokens += summaryUsage.cacheReadTokens;
    usage.reasoningTokens += summaryUsage.reasoningTokens ?? 0;
    usage.totalTokens += summaryUsage.inputTokens + summaryUsage.outputTokens;
  }

  return usage;
}

function projectTitle(events: readonly SessionEvent[]): string | null {
  let title: string | null = null;
  for (const event of events) {
    if (event.type !== 'session/title') continue;
    title = (event.data as { title: string }).title;
  }
  return title;
}
