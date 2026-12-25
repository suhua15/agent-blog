import { toFinishReason, type FinishReason } from '@/agent/upstream/upstreamClassify';

/**
 * 统一的 Chat Completion 流解析器（公共）
 *
 * 【为什么要有它】
 * 上游 Chat Completion 的 SSE 解析只此一份：从前手写的版本只读 `delta.content`、丢弃
 * `delta.tool_calls`、忽略 `finish_reason`，且尾部 buffer 只处理一次（干脆丢掉最后一帧）——
 * 这些缺陷在这里一次性修掉。
 *
 * `tool_calls` 的 `arguments` 是**分片下发**的，必须按 `index` 累加字符串再整体 `JSON.parse` ——
 * 这是整条链路里最容易写错的一段，只写一份就把风险收敛到一处。
 *
 * 【本模块的边界】
 * - **不做业务裁决**：`finish_reason` 只做归一化（`toFinishReason`），**不判断**落库角色 / 是否重试 /
 *   怎么提示用户 —— 那是 `classifyFinishReason` 与各路调用方的事。
 * - **不做业务换算**：`usage` 原样给出上游数值，不填 `model` / `protocol` / `costCnyMicro`。
 * - **不读时钟**：不调 `Date.now()`。首字延迟 / 总耗时由调用方在自己的回调里计算，
 *   这样解析器在服务端与浏览器里行为一致、可被单测（本项目暂无测试框架，但别把时钟焊死）。
 * - **无 Node / 无 DOM**：只用 Web 标准（`ReadableStream` / `TextDecoder`），两边都能直接调用。
 *   严禁 import `prisma` / `next/server`。
 */

/** 上游 usage 的原始数值（解析层不做业务换算） */
export interface UpstreamUsage {
  /** 上行 prompt token 数 */
  promptTokens: number;
  /** 下行 completion token 数 */
  completionTokens: number;
  /** 总 token 数（上游未给时按 prompt + completion 兜底） */
  totalTokens: number;
  /**
   * prompt cache 命中的 token 数
   *
   * ⚠️ 各家字段名不统一（DeepSeek `prompt_cache_hit_tokens`、OpenAI `prompt_tokens_details.cached_tokens`），
   * 本函数把已知形态都认一遍。命中部分单价更低（见 `pricing.ts`），
   * 先前两路都硬编码为 0 —— 那会让展示的参考成本偏高。
   */
  cachedTokens: number;
  /**
   * **思考**（reasoning）token 数：只认 OpenAI 形态的 `completion_tokens_details.reasoning_tokens`（各家字段名不统一）。
   * 它**只作观测**（落进 `assistant/message.usage.reasoningTokens`），不参与额度算式 —— 账仍用 `completionTokens`
   * （那已是「思考 + 回答」的合计 —— DeepSeek 的 `max_tokens` 同时约束两者，见 `01` §9.5）。
   */
  reasoningTokens: number;
}

/** `delta.tool_calls` 的一个分片 */
export interface ToolCallFragment {
  /** 同一轮内第几个工具调用（分片按它分桶累加） */
  index: number;
  /** 上游给的调用 ID（通常只在第一片出现） */
  id?: string;
  /** 函数名（通常只在第一片出现） */
  name?: string;
  /** `arguments` 的**字符串分片** —— 必须累加后再整体 parse，不能逐片 parse */
  argumentsFragment?: string;
}

/** 拼装完成的工具调用 */
export interface AssembledToolCall {
  index: number;
  id: string;
  name: string;
  /** `JSON.parse` 后的参数；解析失败或非对象时为 null */
  arguments: Record<string, unknown> | null;
  /**
   * 解析失败原因（成功为 null）
   *
   * ⚠️ **必须显式交付，不得静默**：在 Agent 循环里，静默丢弃 tool_call 的表现是
   * 「模型不肯用工具」，排查成本极高。
   */
  parseError: string | null;
  /** 拼装时的原始字符串（便于日志与排查） */
  rawArguments: string;
}

/** 解析回调（全部可选：某条钱路只关心其中几项） */
export interface ChatStreamCallbacks {
  /** 正文增量 */
  onDelta?: (text: string) => void;
  /** 推理内容增量（`reasoning_content` / `reasoning`），与正文分开，**不得混进回答** */
  onReasoning?: (text: string) => void;
  /** 工具调用的分片增量（原始分片，供过程可视化） */
  onToolCallDelta?: (fragment: ToolCallFragment) => void;
  /** 某个工具调用的参数拼装完成 */
  onToolCallComplete?: (call: AssembledToolCall) => void;
  /**
   * 收到上游结束原因（已归一化为 `FinishReason`）
   *
   * 这里只做**归一化**（`toFinishReason`），不做任何业务判断 ——
   * 落库角色 / 是否重试 / 提示什么文案由调用方用 `classifyFinishReason` 决定。
   */
  onFinishReason?: (reason: FinishReason) => void;
  /** 上游 usage 帧（通常在流末尾单独一帧，该帧 `choices` 为空） */
  onUsage?: (usage: UpstreamUsage) => void;
  /** 收到无法 `JSON.parse` 的数据行（非致命，仅供观测；不要在这里抛错） */
  onMalformedChunk?: (rawData: string) => void;
  /**
   * 收到**任何**上游数据的信号（含注释行 / keep-alive）—— 空闲超时的重置点
   *
   * 语义回调不够用：思考期可能只有推理增量、甚至只有一帧 keep-alive。
   */
  onActivity?: () => void;
}

/** 内部累加态：一个工具调用的分片拼装过程 */
interface PendingToolCall {
  index: number;
  id: string;
  name: string;
  argumentsText: string;
}

/**
 * 解析上游 Chat Completion 的 SSE 流
 *
 * 生命周期：本函数自己 `getReader()`，读完（或抛错）后释放。
 * **入参是流本体而不是 reader** —— 把 reader 的管理收进本模块，调用方不必关心。
 *
 * @param body 上游响应体流（`upstreamResponse.body`）
 * @param callbacks 解析回调
 */
export async function parseChatCompletionStream(
  body: ReadableStream<Uint8Array>,
  callbacks: ChatStreamCallbacks,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const pendingToolCalls = new Map<number, PendingToolCall>();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      // 「有数据到达」是唯一的空闲计时器重置点 —— 它先于任何解析（注释行、粘包、半行都算）
      callbacks.onActivity?.();
      buffer += decoder.decode(value, { stream: true });

      // 逐行消费；最后一段可能是不完整行，留在 buffer 里等下一块拼接
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        consumeSseLine(line, callbacks, pendingToolCalls);
      }
    }

    // ★ 尾部补处理：上游最后一个 chunk 常常**不带换行符**，读循环退出时它还留在 buffer 里。
    //   现有两份实现里，服务端勉强处理了、浏览器直接丢弃 —— 统一后必须补上这一步，
    //   否则最后一段正文、甚至最后的 finish_reason 会静默丢失。
    buffer += decoder.decode();
    if (buffer.trim()) {
      consumeSseLine(buffer, callbacks, pendingToolCalls);
    }
  } finally {
    // 即便中途抛错，也要把「已拼装但未交付」的工具调用交出去。
    // 静默丢掉等于让调用方以为「模型没要求调工具」—— 而在 P1 的循环里，那正是启动信号。
    flushPendingToolCalls(callbacks, pendingToolCalls);
    try {
      reader.releaseLock();
    } catch {
      // 流已出错 / 已取消时释放可能失败，不影响调用方
    }
  }
}

/**
 * 消费一行 SSE 文本
 *
 * 只认 `data:` 行：SSE 注释（`: keepalive`）与 `event:` / `id:` 行一律跳过。
 */
function consumeSseLine(
  line: string,
  callbacks: ChatStreamCallbacks,
  pendingToolCalls: Map<number, PendingToolCall>,
): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  // SSE 注释行（部分网关用它保活）
  if (trimmed.startsWith(':')) return;
  if (!trimmed.startsWith('data:')) return;

  const data = trimmed.slice(5).trim();
  if (!data || data === '[DONE]') return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    // 非致命：一行坏数据不该终结整轮回答。交给调用方观测。
    callbacks.onMalformedChunk?.(data);
    return;
  }

  if (!parsed || typeof parsed !== 'object') return;
  const payload = parsed as Record<string, unknown>;

  // usage 帧：开了 stream_options.include_usage 时，上游在流末尾单独发一帧，该帧 choices 为空
  if (payload.usage && typeof payload.usage === 'object') {
    callbacks.onUsage?.(extractUsage(payload.usage as Record<string, unknown>));
  }

  const choice = Array.isArray(payload.choices)
    ? (payload.choices[0] as Record<string, unknown> | undefined)
    : undefined;
  if (!choice) return;

  const delta =
    choice.delta && typeof choice.delta === 'object'
      ? (choice.delta as Record<string, unknown>)
      : undefined;

  if (delta) {
    const content = delta.content;
    if (typeof content === 'string' && content) {
      callbacks.onDelta?.(content);
    }

    // 推理内容：与正文严格分开，绝不混进回答（否则思考过程会被当成答案落库）
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (typeof reasoning === 'string' && reasoning) {
      callbacks.onReasoning?.(reasoning);
    }

    const rawToolCalls = delta.tool_calls;
    if (Array.isArray(rawToolCalls)) {
      for (const rawToolCall of rawToolCalls) {
        const fragment = extractToolCallFragment(rawToolCall);
        if (!fragment) continue;
        accumulateToolCall(pendingToolCalls, fragment);
        callbacks.onToolCallDelta?.(fragment);
      }
    }
  }

  const rawFinishReason = choice.finish_reason;
  if (typeof rawFinishReason === 'string' && rawFinishReason) {
    // finish_reason 到达即代表本轮所有 tool_call 的 arguments 已经下发完 ——
    // 先交付工具调用，再上报结束原因（顺序反了会让调用方拿到「结束了但没有工具」）
    flushPendingToolCalls(callbacks, pendingToolCalls);
    const normalized = toFinishReason(rawFinishReason);
    // 未映射的结束原因留一条日志：事件行只留归一化后的码，原始值是「上游协议变了」的唯一线索
    if (!normalized) console.warn('[Ask Upstream] 未识别的 finish_reason', rawFinishReason);
    callbacks.onFinishReason?.(normalized ?? 'unknown');
  }
}

/** 把上游 usage 对象抽成本模块的原始数值结构 */
function extractUsage(raw: Record<string, unknown>): UpstreamUsage {
  const promptTokens = toFiniteNumber(raw.prompt_tokens);
  const completionTokens = toFiniteNumber(raw.completion_tokens);
  const reportedTotal = toFiniteNumber(raw.total_tokens);

  return {
    promptTokens,
    completionTokens,
    totalTokens: reportedTotal || promptTokens + completionTokens,
    cachedTokens: extractCachedTokens(raw),
    reasoningTokens: extractReasoningTokens(raw),
  };
}

/**
 * 抽取 prompt cache 命中数
 *
 * 字段名各家不统一，把已知形态都认一遍：
 * - DeepSeek：`prompt_cache_hit_tokens`
 * - OpenAI：`prompt_tokens_details.cached_tokens`
 */
function extractCachedTokens(raw: Record<string, unknown>): number {
  const direct = toFiniteNumber(raw.prompt_cache_hit_tokens);
  if (direct > 0) return direct;

  const details = raw.prompt_tokens_details;
  if (details && typeof details === 'object') {
    return toFiniteNumber((details as Record<string, unknown>).cached_tokens);
  }
  return 0;
}

/** 抽思考 token 数（OpenAI 形态 `completion_tokens_details.reasoning_tokens`；不报该字段的模型恒为 0） */
function extractReasoningTokens(raw: Record<string, unknown>): number {
  const details = raw.completion_tokens_details;
  if (details && typeof details === 'object') {
    return toFiniteNumber((details as Record<string, unknown>).reasoning_tokens);
  }
  return 0;
}

/** 从一行 `delta.tool_calls` 元素里抽出分片（不是对象则返回 null） */
function extractToolCallFragment(raw: unknown): ToolCallFragment | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const fn =
    obj.function && typeof obj.function === 'object'
      ? (obj.function as Record<string, unknown>)
      : undefined;

  return {
    index: toFiniteNumber(obj.index),
    id: typeof obj.id === 'string' && obj.id ? obj.id : undefined,
    name: fn && typeof fn.name === 'string' && fn.name ? fn.name : undefined,
    argumentsFragment: fn && typeof fn.arguments === 'string' ? fn.arguments : undefined,
  };
}

/** 把一个分片累加进对应 index 的拼装态 */
function accumulateToolCall(
  pendingToolCalls: Map<number, PendingToolCall>,
  fragment: ToolCallFragment,
): void {
  const existing = pendingToolCalls.get(fragment.index) ?? {
    index: fragment.index,
    id: '',
    name: '',
    argumentsText: '',
  };

  // id 与 name 通常只出现在第一片，后续分片为空字符串，不能覆盖已有值
  if (fragment.id) existing.id = fragment.id;
  if (fragment.name) existing.name = fragment.name;
  // ★ arguments 是字符串分片，必须累加后整体 parse
  if (fragment.argumentsFragment) existing.argumentsText += fragment.argumentsFragment;

  pendingToolCalls.set(fragment.index, existing);
}

/**
 * 交付所有已拼装完成的工具调用，并清空累加态
 *
 * 先 `clear()` 再回调：避免回调内部再次触发 flush 时重复交付。
 */
function flushPendingToolCalls(
  callbacks: ChatStreamCallbacks,
  pendingToolCalls: Map<number, PendingToolCall>,
): void {
  if (pendingToolCalls.size === 0) return;

  const calls = [...pendingToolCalls.values()].sort((left, right) => left.index - right.index);
  pendingToolCalls.clear();

  for (const call of calls) {
    const rawArguments = call.argumentsText.trim();
    let parsedArguments: Record<string, unknown> | null = null;
    let parseError: string | null = null;

    if (!rawArguments) {
      // 模型要调一个无参工具 —— 空参数是合法的，不算失败
      parsedArguments = {};
    } else {
      try {
        const value: unknown = JSON.parse(rawArguments);
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          parsedArguments = value as Record<string, unknown>;
        } else {
          parseError = '工具参数不是 JSON 对象';
        }
      } catch (error) {
        parseError = error instanceof Error ? error.message : '工具参数 JSON 解析失败';
      }
    }

    callbacks.onToolCallComplete?.({
      index: call.index,
      id: call.id,
      name: call.name,
      arguments: parsedArguments,
      parseError,
      rawArguments,
    });
  }
}

/** 只接受有限数值，其余（undefined / null / 字符串 / NaN）一律为 0 */
function toFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
