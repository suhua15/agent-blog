import {
  createClientGeneratedId,
  type AgentStepStatus,
} from '@/agent/events/steps';
import type { LoopMessage, LoopToolCall } from '@/agent/loop/agentLoop';
import type { ModelOutputBlock } from '@/agent/loop/modelOutput';
import type { AgentLoopStopReason } from '@/agent/loop/loopGuards';
import type {
  CallFailedReason,
  EventContentBlock,
  EventMessage,
  EventSelection,
  EventUsage,
  SessionEvent,
  SessionEventInput,
  TurnBlockedReason,
  TurnEndReason,
} from '@/agent/events/sessionEvents';

/**
 * **事件构造器**（🌐 浏览器 + 服务端共用）
 *
 * 【它做什么】把循环里「刚刚发生了什么」翻成一条条 `SessionEventInput`（07 §3.3 的形状）。
 * 不读时钟（`time` 由调用方给）、不发请求、不 import prisma / next / DOM —— 纯函数，
 * 所以自费（浏览器）与免费（服务端）两条路**共用同一份构造规则**，不会各写一套形状。
 *
 * 【为什么不用「先拼 wire 再解析回来」】loop 内部已经有结构化的 `LoopMessage`（驼峰 `toolCalls` /
 * `toolCallId`），再从 wire 文本反解回中立块就是**两套翻译** —— 那正是本仓反复踩过的坑
 * （`toWireMessage` / `toLoopMessage` 的注释里写着「只写正方向、反向另写一套就是复发点」）。
 * 这里直接从中立结构出发，wire 只在**发请求那一刻**由适配器生成（07 §3.5）。
 */

/** 构造一条事件时脚本侧的上下文（`turn` / `step` 来自循环自己的计数） */
export interface EventContext {
  /** 第几轮（同一个 run 内恒定） */
  turn: number;
  /** 第几步（一次模型调用的序号；工具执行不占步号） */
  step: number;
  /** 事件真实发生时刻（epoch 毫秒） */
  time: number;
}

/** 循环消息 → 中立消息 */
export function toEventMessage(
  message: LoopMessage,
  options: {
    /**
     * 本步产出的**有序内容块**（思考 + 正文）：按到达次序落在内容块最前面
     *
     * 思考块是**过程记录、不是回答的一部分**：它只挂在 assistant 消息上，
     * 既不进回答正文、也不回灌给模型（装配侧只取 text 块，见 `blocksToText`）。
     */
    contentBlocks?: readonly ModelOutputBlock[];
    /** 工具结果是否失败（决定 `tool-result` 块的 `isError`） */
    isError?: boolean;
    /** 工具结果里**我们自己的那句话**（写在围栏之外）：库里与载荷**分栏**存，回放时按同一处规则重拼 */
    footnote?: string | null;
    /** 注入类 user 消息的来源信息（不传即真人提问） */
    injection?: { plugin: string; summary?: string };
  } = {},
): EventMessage {
  const id = createClientGeneratedId();

  if (message.role === 'system') {
    return {
      id,
      role: 'system',
      content: [{ type: 'text', text: message.content }],
      source: { kind: 'plugin', plugin: 'ask-system-prompt' },
    };
  }

  if (message.role === 'assistant') {
    // 内容块按**到达次序**入列（真交错时次序就写在数组里）；工具调用块接在末尾 ——
    // 线上那条 assistant 消息本就是 `{content, tool_calls}` 两个字段，「正文夹在工具调用之间」
    // 表达不出来，不在这里造一条线格式没有的次序。
    const content: EventContentBlock[] = (options.contentBlocks ?? []).map((block) =>
      block.type === 'reasoning'
        ? {
            type: 'reasoning',
            text: block.text,
            ...(block.startedAt ? { startedAt: block.startedAt } : {}),
            ...(block.finishedAt ? { finishedAt: block.finishedAt } : {}),
          }
        : { type: 'text', text: block.text },
    );
    for (const call of message.toolCalls) content.push(toToolCallBlock(call));
    return {
      id,
      role: 'assistant',
      content,
      // provider / model 由适配器在发请求时补；这里记「谁产出的」这一层事实
      source: { kind: 'model', provider: 'unset', model: 'unset' },
    };
  }

  if (message.role === 'tool') {
    return {
      id,
      role: 'user',
      content: [
        {
          type: 'tool-result',
          toolCallId: message.toolCallId,
          content: [{ type: 'text', text: message.content }],
          ...(options.footnote ? { footnote: options.footnote } : {}),
          ...(options.isError ? { isError: true } : {}),
        },
      ],
      source: { kind: 'tool', callId: message.toolCallId },
    };
  }

  return {
    id,
    role: 'user',
    content: [{ type: 'text', text: message.content }],
    source: options.injection
      ? options.injection.summary
        ? {
            kind: 'plugin',
            plugin: options.injection.plugin,
            form: 'notice',
            summary: options.injection.summary,
          }
        : // 不带 summary 的注入（如当轮选区块）：只声明「谁产的」，不假装是通知类
          { kind: 'plugin', plugin: options.injection.plugin }
      : { kind: 'user' },
  };
}

/** 工具调用 → 内容块（`arguments` 必须是**原始 JSON 串**：上游只认字符串） */
export function toToolCallBlock(call: LoopToolCall): EventContentBlock {
  return { type: 'tool-call', id: call.id, name: call.name, arguments: call.rawArguments };
}

/** `assistant/message`（模型步的产出；`usage` / `interrupted` **缺省即省略**） */
export function buildAssistantMessageEvent(params: {
  message: LoopMessage;
  context: EventContext;
  /**
   * 本步产出的**有序内容块**（思考 + 正文）
   *
   * **必填**：这条事件的内容块只从这里来（不再从 `message.content` 推断）—— 免费路径是单跳、
   * 没有「块」这个概念，它传 `[{ type: 'text', text }]`（见 `free/settlement.ts`）。
   * 不留「忘了传就静默丢掉正文」的缝。
   */
  contentBlocks: readonly ModelOutputBlock[];
  provider: string;
  model: string;
  usage?: EventUsage | null;
  interrupted?: boolean;
  /**
   * 这条回答的**本轮结论码**（六态分类器的码，或护栏停止原因本身）
   *
   * 正常答完为 null（缺省即省略）。⚠️ 它与各步自己的 `step/end.errorCode` 不冲突：
   * 步级答「某一步怎么回事」，这条答「这一轮最终怎么回事」—— 免费路径没有步事件、
   * 护栏停下时每一步又都是 ok，这两类情况的码只有这里能落。
   */
  errorCode?: string | null;
}): SessionEventInput<'assistant/message'> {
  const message = toEventMessage(params.message, { contentBlocks: params.contentBlocks });
  return {
    id: createClientGeneratedId(),
    type: 'assistant/message',
    time: params.context.time,
    data: {
      turn: params.context.turn,
      step: params.context.step,
      message: { ...message, source: { kind: 'model', provider: params.provider, model: params.model } },
      ...(params.usage ? { usage: params.usage } : {}),
      ...(params.interrupted ? { interrupted: true as const } : {}),
      ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    },
    surfaceOp: { op: 'append' },
  };
}

/** `user/message`（真人提问，或循环注入的上下文；`selection` 只喂界面） */
export function buildUserMessageEvent(params: {
  message: LoopMessage;
  context: EventContext;
  /**
   * 这条消息的 ID（**必须给**，且必须是本轮 run 的锚点 `userMessageId`）
   *
   * 【为什么不能自己生成】界面把轨迹按 `step.userMessageId` 锚到气泡上（`askStepGrouping`），
   * 而气泡那一侧的 ID 就是这条 `user/message` 的 `message.id` —— 同一个值。事件里再生成一个新 ID，
   * 两条线就会各认各的锚点，轨迹挂不到气泡上（刷新后尤其明显）。
   */
  messageId: string;
  selection?: EventSelection | null;
  injection?: { plugin: string; summary?: string };
  rpcId?: string | null;
}): SessionEventInput<'user/message'> {
  const message = toEventMessage(params.message, { injection: params.injection });
  const source =
    message.source.kind === 'user' && params.rpcId
      ? ({ kind: 'user', rpcId: params.rpcId } as const)
      : message.source;

  return {
    id: createClientGeneratedId(),
    type: 'user/message',
    time: params.context.time,
    data: {
      turn: params.context.turn,
      step: params.context.step,
      message: { ...message, id: params.messageId, source },
      ...(params.selection ? { selection: params.selection } : {}),
    },
    surfaceOp: { op: 'append' },
  };
}

/** `tool/result`（工具步的产出；`footnote` / `error` / `meta` 缺省即省略） */
export function buildToolResultEvent(params: {
  message: Extract<LoopMessage, { role: 'tool' }>;
  context: EventContext;
  isError: boolean;
  /** 我们自己的补充说明（写在围栏之外）；**与载荷分栏存**，回放时重拼 */
  footnote?: string | null;
  error?: { name: string; code: string; reason?: string } | null;
  meta?: unknown;
}): SessionEventInput<'tool/result'> {
  const message = toEventMessage(params.message, {
    isError: params.isError,
    footnote: params.footnote,
  });
  return {
    id: createClientGeneratedId(),
    type: 'tool/result',
    time: params.context.time,
    data: {
      turn: params.context.turn,
      step: params.context.step,
      message,
      ...(params.error ? { error: params.error } : {}),
      ...(params.meta === undefined ? {} : { meta: params.meta }),
    },
    surfaceOp: { op: 'append' },
  };
}

/** `compaction/prune`：一条工具结果被裁剪的审计证据（log-only，只服务审计与后续轨迹） */
export function buildToolResultPruneAuditEvent(params: {
  original: SessionEvent<'tool/result'>;
  time: number;
  shadowedTokenCount: number;
}): SessionEventInput<'compaction/prune'> {
  const { original } = params;
  return {
    id: createClientGeneratedId(),
    type: 'compaction/prune',
    time: params.time,
    data: {
      turn: original.data.turn,
      step: original.data.step,
      shadowedRange: { start: original.seq, end: original.seq },
      shadowedSeqs: [original.seq],
      shadowedTokenCount: params.shadowedTokenCount,
    },
    ignorable: true,
  };
}

/** `tool/result` 替换行：只换正文与脚注，身份沿用它自己（`message.id` / `toolCallId` / `turn` / `step`） */
export function buildToolResultReplacementEvent(params: {
  original: SessionEvent<'tool/result'>;
  message: EventMessage;
  time: number;
}): SessionEventInput<'tool/result'> {
  const { original } = params;
  return {
    id: createClientGeneratedId(),
    type: 'tool/result',
    time: params.time,
    data: { ...original.data, message: params.message },
    surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
    sourceEventSeqs: [original.seq],
  };
}

/** `compaction/start`：摘要事务开始（审计行，`step` 为 null） */
export function buildCompactionStartEvent(params: {
  turn: number;
  triggerRatio: number;
  time: number;
}): SessionEventInput<'compaction/start'> {
  return {
    id: createClientGeneratedId(),
    type: 'compaction/start',
    time: params.time,
    data: { turn: params.turn, step: null, triggerRatio: params.triggerRatio },
    ignorable: true,
  };
}

/** `compaction/summary`：摘要的审计证据（被遮蔽集合 + 规模 + 那次调用的用量 + 失败码 / 截断标记） */
export function buildCompactionSummaryEvent(params: {
  turn: number;
  startSeq: number;
  endSeq: number;
  shadowedSeqs: number[];
  summarizedTurns: number;
  summarizedMessages: number;
  shadowedTokenCount: number;
  summaryUsage: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    estimated?: true;
  };
  errorCode: 'channel_error' | 'timeout' | 'empty_summary' | 'nothing_to_compact' | null;
  truncated?: boolean;
  time: number;
}): SessionEventInput<'compaction/summary'> {
  return {
    id: createClientGeneratedId(),
    type: 'compaction/summary',
    time: params.time,
    data: {
      turn: params.turn,
      step: null,
      startSeq: params.startSeq,
      endSeq: params.endSeq,
      shadowedSeqs: params.shadowedSeqs,
      summarizedTurns: params.summarizedTurns,
      summarizedMessages: params.summarizedMessages,
      shadowedTokenCount: params.shadowedTokenCount,
      summaryUsage: params.summaryUsage,
      errorCode: params.errorCode,
      ...(params.truncated ? { truncated: true as const } : {}),
    },
    ignorable: true,
  };
}

/**
 * 摘要节点（surface 行）：`plugin:'compaction'` 的纪要正文，替换掉被压掉的那段历史
 *
 * `step` 写 `0`（哨兵 = 本轮开步之前）：surface 行的 `turn`/`step` 必须都是非负整数，`null` 会被整条丢弃。
 */
export function buildCompactionNodeEvent(params: {
  turn: number;
  text: string;
  startSeq: number;
  endSeq: number;
  sourceEventSeqs: number[];
  messageId: string;
  time: number;
}): SessionEventInput<'user/message'> {
  return {
    id: createClientGeneratedId(),
    type: 'user/message',
    time: params.time,
    data: {
      turn: params.turn,
      step: 0,
      message: {
        id: params.messageId,
        role: 'user',
        content: [{ type: 'text', text: params.text }],
        source: { kind: 'plugin', plugin: 'compaction' },
      },
    },
    surfaceOp: { op: 'replace', startSeq: params.startSeq, endSeq: params.endSeq },
    sourceEventSeqs: params.sourceEventSeqs,
  };
}

/** `compaction/end`：摘要事务结束（成功带规模，失败 / 中断带码） */
export function buildCompactionEndEvent(params: {
  turn: number;
  shadowedCount: number;
  errorCode: string | null;
  aborted?: boolean;
  /** 失败/中断时的上游判别证据与已花掉的用量（有用量才结算；两者都缺省即省略） */
  diagnostics?: {
    finishReason: string | null;
    summaryUsage?: {
      model: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      reasoningTokens?: number;
      estimated?: true;
    };
  };
  time: number;
}): SessionEventInput<'compaction/end'> {
  return {
    id: createClientGeneratedId(),
    type: 'compaction/end',
    time: params.time,
    data: {
      turn: params.turn,
      step: null,
      shadowedCount: params.shadowedCount,
      errorCode: params.errorCode,
      ...(params.aborted ? { aborted: true as const } : {}),
      ...(params.diagnostics ? params.diagnostics : {}),
    },
    ignorable: true,
  };
}

/** `turn/start`（打开第 N 轮；投影靠它数轮号与分组） */
export function buildTurnStartEvent(params: {
  turn: number;
  time: number;
}): SessionEventInput<'turn/start'> {
  return {
    id: createClientGeneratedId(),
    type: 'turn/start',
    time: params.time,
    data: { turn: params.turn },
  };
}

/**
 * 循环的停止原因 → `turn/end` 的原因
 *
 * 日志的枚举比循环的窄，所以护栏原因**按大类归并**：只有「步数用尽」有自己的一档，
 * 其余护栏（累计 token / 墙钟 / 连续工具失败）都归 `error`。
 * ⚠️ 精确原因不会因此丢掉 —— 它落在这条 `turn/end` 的 `errorCode` 里（同一批写下去），
 * 它是**轮级事实**：护栏停下时每一步都是 ok，除了这里没有别处可落。
 * `'error'` 这一路是循环之外的异常（模型调用失败被原样抛出）—— 它不属于循环的停止原因枚举，
 * 但同样要有一档能表达「这一轮没跑完就断了」。
 */
export function toTurnEndReason(stopReason: AgentLoopStopReason | 'error'): TurnEndReason {
  if (stopReason === 'max_total_steps') return 'max_steps';
  if (stopReason === 'completed' || stopReason === 'aborted' || stopReason === 'error') {
    return stopReason;
  }
  return 'error';
}

/**
 * `turn/end`（关闭该轮并给出结论）
 *
 * 我们的枚举比 dsh 窄（只记真实会发生的四种），所以要**两处一起填**：
 * `reason` 给界面一句「答完了 / 被截断了 / 中断了」，`errorCode` 给排查一个精确原因。
 * ⚠️ 不能因为拿不到原因就一律写成 `completed` —— 界面靠它提示「回答被截断」。
 */
export function buildTurnEndEvent(params: {
  turn: number;
  reason: TurnEndReason;
  time: number;
  /** 轮级细码（护栏的精确原因 / 上游失败类别）；缺省即省略（正常收尾没有码） */
  errorCode?: string | null;
}): SessionEventInput<'turn/end'> {
  return {
    id: createClientGeneratedId(),
    type: 'turn/end',
    time: params.time,
    data: {
      turn: params.turn,
      reason: params.reason,
      ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    },
  };
}

/**
 * `assistant/call-failed`（一次**没能正常结算**的上游调用 —— log-only）
 *
 * `reason` 说为什么没成，`retried` 说还有没有下一次：两维分开，行自描述。
 * 没有它，日志只剩 `step/end.errorCode`：试了几次、换过哪个模型、最后为什么放弃全无痕迹。
 */
export function buildAssistantCallFailedEvent(params: {
  turn: number;
  step: number;
  /** 为什么没成（值域见 `UPSTREAM_ERROR_CLASSES` + `user_cancelled`） */
  reason: CallFailedReason;
  /** 还有下一次（紧接的 `llm/retry` 那一次）；终局时省略 */
  retried?: true;
  time: number;
}): SessionEventInput<'assistant/call-failed'> {
  return {
    id: createClientGeneratedId(),
    type: 'assistant/call-failed',
    time: params.time,
    data: {
      turn: params.turn,
      step: params.step,
      reason: params.reason,
      ...(params.retried ? { retried: true } : {}),
    },
  };
}

/**
 * `llm/retry`（决定再试一次的那一刻：同模型重试 / 换模型）
 *
 * 与 `llm/retry-started` 配成一对：这条说「决定了什么、为什么、等多久」，
 * 那条说「退避结束，第 N 次尝试真的开始了」。分开记是因为中间隔着一个退避等待 ——
 * 用户点停止、页面被杀都可能落在这个窗口里（那时只有前者、没有后者）。
 */
export function buildLlmRetryEvent(params: {
  turn: number;
  step: number;
  /** 下一次尝试是该模型的第几次（1 = 首次） */
  attempt: number;
  /** 为什么再试（`retry_same_model` / `switch_model` + 失败类别），人可读即可 */
  reason: string;
  time: number;
}): SessionEventInput<'llm/retry'> {
  return {
    id: createClientGeneratedId(),
    type: 'llm/retry',
    time: params.time,
    data: {
      turn: params.turn,
      step: params.step,
      attempt: params.attempt,
      reason: params.reason,
    },
  };
}

/** `llm/retry-started`（整次调用里第 2 次及以后的尝试真的开始：退避已过，或换通道后直接开打） */
export function buildLlmRetryStartedEvent(params: {
  turn: number;
  step: number;
  attempt: number;
  time: number;
}): SessionEventInput<'llm/retry-started'> {
  return {
    id: createClientGeneratedId(),
    type: 'llm/retry-started',
    time: params.time,
    data: { turn: params.turn, step: params.step, attempt: params.attempt },
  };
}

/** `system/message`（渲染后的系统提示词：会话首节点；提示词变了就再写一条） */
export function buildSystemMessageEvent(params: {
  text: string;
  context: EventContext;
}): SessionEventInput<'system/message'> {
  return {
    id: createClientGeneratedId(),
    type: 'system/message',
    time: params.context.time,
    data: {
      turn: params.context.turn,
      step: params.context.step,
      message: {
        id: createClientGeneratedId(),
        role: 'system',
        content: [{ type: 'text', text: params.text }],
        source: { kind: 'plugin', plugin: 'ask-system-prompt' },
      },
    },
    surfaceOp: { op: 'append' },
  };
}

/**
 * 界面提示行的**唯一措辞**
 *
 * 【为什么要有它】同一句话有两个消费方：写进日志的 `app/notice`（刷新后从投影重建）与
 * 当场 append 到界面的那条系统提示。两处各写一遍字面量，改一处忘一处就会出现
 * 「刷新前后两句话长得不一样」——而这种漂移没人会去核对。所以措辞只在这里拼一次。
 */
export function formatNoticeText(message: string): string {
  return `⚠️ **提示**：${message}`;
}

/**
 * 「这一轮没开起来」的三档措辞（读侧渲染 `app/turn-blocked` 时用）
 *
 * 【为什么文案在代码里、不在事件里】事件只存**码**（`reason` + `errorCode`）：冻进日志就等于把
 * 一份文案写死在历史里，改措辞要去改历史行。与 `LOOP_STOP_MESSAGE`（轮为什么停）同思路 ——
 * 那边也是「事件存 `turn/end.reason`，人话由展示层拼」。
 */
export const TURN_BLOCKED_MESSAGE: Record<TurnBlockedReason, string> = {
  surface_unavailable: '本轮提问没有发出去（日志写入暂时不可用），请重试。',
  surface_rejected: '本轮提问未能写入日志（被拒绝），这一轮不会被记录。',
  user_aborted: '本轮在提问写入日志之前就被停止了，这一轮没有发生。',
};

/** 一句提示行（细码有就附在括号里）—— 与 `app/notice` 共用同一根前缀，避免两处措辞分叉 */
export function formatTurnBlockedText(reason: TurnBlockedReason, errorCode?: string | null): string {
  const detail = errorCode ? `（${errorCode}）` : '';
  return formatNoticeText(`${TURN_BLOCKED_MESSAGE[reason]}${detail}`);
}

/**
 * `app/notice`（界面提示行，如「⚠️ 提示：免费额度已用完」）
 *
 * ⚠️ 它**不进模型上下文**（没有 `surfaceOp`，也不是 surface 类型）：只喂展示。
 */
export function buildNoticeEvent(params: { text: string; time: number }): SessionEventInput<'app/notice'> {
  return {
    id: createClientGeneratedId(),
    type: 'app/notice',
    time: params.time,
    data: { text: params.text },
    // `app/` 类型一律标 `true`（07 §3.2 逐类登记）：纯展示行，跳过它不会让重建出错
    ignorable: true,
  };
}

/**
 * `app/turn-blocked`：一轮**在开轮批次就没开起来**（没有 `turn/start`、没有提问、循环没跑）
 *
 * 【为什么必须有它】开轮批次是唯一「先写再发」的批次，它的三个非确认出口会让这一轮在日志里
 * 既没有 `turn/start` 也没有提问 —— 而轮内部的行（回答 / 工具结果）走另一条通道、照旧落库。
 * 没有这条行，读日志的人只能看到「一堆没有边界的行」，答不出「这一轮为什么没开起来」。
 *
 * ⚠️ 必须走**归档队列**（fire-and-forget）、不走直写：`user_aborted` 那一档 `signal` 已经 abort，
 * 直写会在预检查直接返回 `aborted`、一条都不发。
 */
export function buildTurnBlockedEvent(params: {
  turn: number;
  reason: TurnBlockedReason;
  /** 细码（体积类拒绝码等）；没有就省略这个键 */
  errorCode?: string | null;
  time: number;
}): SessionEventInput<'app/turn-blocked'> {
  return {
    id: createClientGeneratedId(),
    type: 'app/turn-blocked',
    time: params.time,
    data: {
      turn: params.turn,
      reason: params.reason,
      // 「缺省即省略」：与 `selection` / `usage` 同一约定
      ...(params.errorCode ? { errorCode: params.errorCode } : {}),
    },
    ignorable: true,
  };
}

/** `step/start`（一步开始：`id` 同时是轨迹各行与界面 key 的锚） */
export function buildStepStartEvent(params: {
  context: EventContext;
}): SessionEventInput<'step/start'> {
  return {
    id: createClientGeneratedId(),
    type: 'step/start',
    time: params.context.time,
    data: {
      turn: params.context.turn,
      step: params.context.step,
    },
  };
}

/** `step/end`（一步结束：状态、错误码；起止时刻由本行与 `step/start` 的 `time` 列给出） */
export function buildStepEndEvent(params: {
  context: EventContext;
  status: Exclude<AgentStepStatus, 'running'>;
  errorCode?: string | null;
}): SessionEventInput<'step/end'> {
  return {
    id: createClientGeneratedId(),
    type: 'step/end',
    time: params.context.time,
    data: {
      turn: params.context.turn,
      step: params.context.step,
      status: params.status,
      errorCode: params.errorCode ?? null,
    },
  };
}

/**
 * `tool/call`（**执行前的派发记录**）
 *
 * ⚠️ 它的坐标是**发起它的模型步**，不是工具步 —— 模型产出调用的那一刻就记下；
 * 工具步的入参由投影顺着 `tool-result` 块里的 `toolCallId` 反查回这一行（07 §3.3 · 投影探针钉死的契约）。
 */
export function buildToolCallEvent(params: {
  context: EventContext;
  call: LoopToolCall;
}): SessionEventInput<'tool/call'> {
  return {
    id: createClientGeneratedId(),
    type: 'tool/call',
    time: params.context.time,
    data: {
      turn: params.context.turn,
      step: params.context.step,
      callId: params.call.id,
      name: params.call.name,
      arguments: params.call.rawArguments,
    },
  };
}
