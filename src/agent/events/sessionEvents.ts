import { UPSTREAM_ERROR_CLASSES, type UpstreamErrorClass } from '@/agent/upstream/upstreamClassify';
import { parseSurfaceOp, type SurfaceOp } from '@/agent/events/surfaceOpColumn';

// ─────────────────────────────────────────────────────────────
// 1. 类型清单：4 类 surface + 16 类 log-only（dsh 的 58 里有写入方的）+ 2 类我们自己的
// ─────────────────────────────────────────────────────────────

/**
 * 产生模型消息的四类（dsh 的 `SurfaceEventType`）：**只有它们能携带 `surfaceOp` / `sourceEventSeqs`**
 *
 * 这条不变式在 dsh 是「编译期 + 运行期」双重强制（`Session.append()` 处）。我们对应的是
 * 「列可空无默认 + 写入端点按本清单强制」（07 §2.2 · §3.1 规则 1）。
 */
export const SURFACE_EVENT_TYPES = ['system/message', 'user/message', 'assistant/message', 'tool/result'] as const;
export type SurfaceEventType = (typeof SURFACE_EVENT_TYPES)[number];

/** 只记日志、不进模型上下文的事件（07 §3.2 里 dsh 有写入方的 12 个 + 压缩审计 4 类） */
export const LOG_EVENT_TYPES = [
  'turn/start',
  'turn/end',
  'step/start',
  'step/end',
  'tool/call',
  'assistant/call-failed',
  'llm/retry',
  'llm/retry-started',
  'request/header',
  'request/context',
  'model/selection',
  'session/title',
  'compaction/prune',
  'compaction/start',
  'compaction/summary',
  'compaction/end',
] as const;
export type LogEventType = (typeof LOG_EVENT_TYPES)[number];

/**
 * 我们自己的扩展类型（**不在 dsh 的 58 里**，07 §3.2 · §4 第 6 条）
 *
 * 一律用 `app/` 命名空间：dsh 的 58 个按域前缀分（`turn/` `step/` `tool/` `hook/` `team/` …），
 * `app/` 不在其中 —— 将来 dsh 新增类型时不会与我们撞名。
 */
export const APP_EVENT_TYPES = ['app/notice', 'app/turn-blocked'] as const;
export type AppEventType = (typeof APP_EVENT_TYPES)[number];

/** 全部有写入方的类型 */
export const SESSION_EVENT_TYPES = [...SURFACE_EVENT_TYPES, ...LOG_EVENT_TYPES, ...APP_EVENT_TYPES] as const;
export type SessionEventType = (typeof SESSION_EVENT_TYPES)[number];

export function isSurfaceEventType(type: unknown): type is SurfaceEventType {
  return (SURFACE_EVENT_TYPES as readonly unknown[]).includes(type);
}

export function isSessionEventType(type: unknown): type is SessionEventType {
  return (SESSION_EVENT_TYPES as readonly unknown[]).includes(type);
}

/**
 * `surfaceOp` 与「是不是 surface 类型」的一致性判定（07 §2.2 不变式的**可执行副本**）
 *
 * 【为什么只有这一份】写入端点（`/events` 的 `sanitizeEvent`）与读取端点（`parseSessionEventRow`）
 * 必须给出**同一个答案**：写入端判合法才落库，读取端判不合法就丢弃。两处各写一遍，就会在
 * 「什么算坏行」上分叉 —— 表现是「明明写进去了，读出来却被丢」，且不报错。
 *
 * 【两件事，顺序不能换】
 * 1. **归一化**：`surfaceOp` 只认形状合法的对象（`{op:'append'}` / `{op:'replace',startSeq,endSeq}`，定义在 `surfaceOpColumn.ts`），
 *    其余（`undefined` / `null` / 拼错的值如 `{op:'APPEND'}`）一律折成 `null` —— 于是「写了非法值」与「没写」同命运，**不会被静默当成合法值**；
 * 2. **「当且仅当」**：surface 类型 ⟺ 有 `surfaceOp`，**两个方向都查**。写成一条不等式
 *    （`isSurface !== (surfaceOp !== null)`）是因为它无法只写一半：拆成两个 `if` 必漏一边。
 *
 * 通过 → `{ isSurface, surfaceOp }`（`isSurface` 顺带给调用方查 `sourceEventSeqs` 用，免得再判一次）；
 * 不合法 → `null`，调用方**整条丢弃**（不做「部分可用」，见本文件第 5 节口径）。
 *
 * 入参就是**原始事件对象**（线上 JSON 或 `asRecord` 的结果，只读它的 `type` / `surfaceOp` 两个键）：
 * 收整个对象而不是两个位置参数，是因为两者都是 `unknown`，位置写反编译器看不出来。
 */
export function resolveSurfaceOp(
  raw: Record<string, unknown>,
): { isSurface: boolean; surfaceOp: SurfaceOp | null } | null {
  const isSurface = isSurfaceEventType(raw.type);
  const surfaceOp = parseSurfaceOp(raw.surfaceOp);
  return isSurface === (surfaceOp !== null) ? { isSurface, surfaceOp } : null;
}

// ─────────────────────────────────────────────────────────────
// 2. 消息与内容块（中立表示：**不是**厂商 wire 格式）
// ─────────────────────────────────────────────────────────────

/**
 * 消息来源：`kind` 回答「**谁产的**」（07 §2.3）
 *
 * - `user`：真人提问（可带 `rpcId`）
 * - `plugin`：程序注入（系统提示词、运行上下文、收尾指令…），带 `form` / `summary` / `sections`
 * - `model`：模型产出
 * - `tool`：工具结果（由 user 角色的消息承载）
 *
 * ⚠️ 词汇表是**合并可扩展**的（dsh 那边已登记 15 个 `kind`）：消费方一律 `switch` 已知项 +
 * `default` 兜底，**不许写死这 4 个**。这里只声明我们会写的那些（07 §2.3 · §3.3 义务 1）。
 */
export type EventMessageSource =
  | { kind: 'user'; rpcId?: string }
  | {
      kind: 'plugin';
      plugin: string;
      /** 这是什么性质的东西（语义，**永远不是视觉**）：缺省即不声明 */
      form?: 'instructions' | 'catalog' | 'snapshot' | 'notice' | 'relay' | 'recall';
      /** 仅 `form: 'notice'`：一句话账目（≤120 字符） */
      summary?: string;
      /** 仅 `form: 'snapshot'`：按装配顺序的具名贡献 */
      sections?: Array<{ name: string; text: string }>;
    }
  | { kind: 'model'; provider: string; model: string }
  | { kind: 'tool'; callId: string };

/** 中立内容块（顺序 = 产出顺序） */
export type EventContentBlock =
  | { type: 'text'; text: string }
  /**
   * 思考块：`startedAt` / `finishedAt` 是它自己首末增量的到达时刻（服务端打点，落库）
   *
   * 只给 reasoning 打点 —— 界面要显示"这一块想了多久"；正文块不打点，省体积。
   */
  | { type: 'reasoning'; text: string; startedAt?: string; finishedAt?: string }
  | { type: 'tool-call'; id: string; name: string; arguments: string }
  | {
      type: 'tool-result';
      toolCallId: string;
      /**
       * 工具取回的**载荷原文**（信封不落库：围栏是「给模型看的措辞」，不是工具的输出）
       *
       * 线上那份与回放那份都由 `wrapToolResultPayload` 现封 —— 三样（载荷 / `footnote` / 调用 ID）
       * 才够重拼出逐字节一致的字节，缺一样都不行。
       */
      content: Array<{ type: 'text'; text: string }>;
      /** 我们自己的补充说明（截断提示 / 重试引导），写在围栏**之外**；缺省即省略 */
      footnote?: string;
      isError?: boolean;
    };

/**
 * 一条消息的中立形态（**存的是这个，不是 wire**）
 *
 * 【为什么存中立形态而不是直接存「发给模型的那串字节」】wire 是**厂商方言**：
 * 换 provider、换协议、改思考回传策略，历史就全部作废。存中立形态后，wire 由适配器
 * 在请求时生成 —— 代价是「只保证语义等价，不保证字节逐字等价」（07 §3.5）。
 */
export interface EventMessage {
  id: string;
  role: 'system' | 'user' | 'assistant';
  content: EventContentBlock[];
  source: EventMessageSource;
}

/**
 * 用量（字段名对齐 dsh；注意是 `cacheReadTokens`，旧消息表时代叫 `cachedTokens`）
 *
 * `reasoningTokens` **可选**：我们目前不单独计量思考 token（上游只在部分模型上报），
 * 按「缺省即省略」不写假 0；`totalTokens` 由投影按 input + output 相加得出，两端口径一致。
 */
export interface EventUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  reasoningTokens?: number;
  /**
   * 用量是**估算值**（上游没给权威 usage，我们按字符折算）
   *
   * 缺省即省略 —— 只有真为估算时才写。少了它，详情页与后台会把估算值当权威价展示
   * （旧消息表时代的 `estimated` 就是为此存在，这里换成 `usage.estimated`）。
   */
  estimated?: true;
}

/**
 * 选区的引用信息（**非模型字段**：只喂界面 —— 提问气泡的引用行与 `§` chip、检索）
 *
 * ⚠️ 这里**没有正文片段**（2026-10-11 删掉 `excerpt`）：服务端不再预注入「选区所在小节」，
 * 正文由模型按需用 `read_article_section` 读。历史行里残留的 `excerpt` 键在读侧被忽略。
 */
export interface EventSelection {
  quote: string;
  heading: string | null;
}

/** 工具失败的**身份**（在模型可见内容之外：模型只看到 `isError` 的块） */
export interface ToolErrorIdentity {
  name: string;
  code: string;
  reason?: string;
}

// ─────────────────────────────────────────────────────────────
// 3. 各 type 的 `data` 形状（07 §3.3 的可执行副本）
// ─────────────────────────────────────────────────────────────

/** 轮结束原因（我们的枚举，比 dsh 窄：只记真实会发生的四种） */
export type TurnEndReason = 'completed' | 'max_steps' | 'aborted' | 'error';

/**
 * 一轮**为什么没开起来**（`app/turn-blocked.reason`）
 *
 * 与 `TurnEndReason` 的分工：后者答「这一轮为什么**停**」（轮已经开了、有 `turn/start`），
 * 这里答「这一轮为什么**没有** `turn/start`」。三档与写入侧的三个非确认出口一一对应。
 */
export type TurnBlockedReason = 'surface_unavailable' | 'surface_rejected' | 'user_aborted';

/** `assistant/call-failed.reason`：上游类别（`UPSTREAM_ERROR_CLASSES`）+ 我们自己的「用户停止」 */
export type CallFailedReason = UpstreamErrorClass | 'user_cancelled';

export interface SessionEventDataMap {
  // ── surface（4）──
  /** 系统提示词：surface 首节点；提示词变了就再写一条（旧的那条被 `replace` 遮蔽） */
  'system/message': { turn: number; step: number; message: EventMessage };
  /** 提问或注入上下文（靠 `data.message.source.kind` 区分）；`selection` 只喂界面 */
  'user/message': {
    turn: number;
    step: number;
    message: EventMessage;
    /** 仅当本轮来自划词提问时才带 */
    selection?: EventSelection;
  };
  /** 模型产出（含思考 / 正文 / 工具调用块）。`interrupted` **仅在真被中断时出现** */
  'assistant/message': {
    turn: number;
    step: number;
    message: EventMessage;
    usage?: EventUsage;
    interrupted?: true;
    /**
     * 这条回答的**本轮结论码**（六态分类器的 `errorCode`，或护栏停止原因本身）
     *
     * 缺省即省略（正常答完不写 null）。它与 `step/end.errorCode` 是**两个粒度**：
     * 那条答「某一步怎么回事」，这条答「这一轮最终怎么回事」。
     * 后者不是冗余 —— 免费路径没有步事件，而护栏停下时每一步都是 ok，
     * 这两类情况的码在步级**无处可落**。
     */
    errorCode?: string;
  };
  /** 工具执行结果（中立形态：user 角色消息 + `tool-result` 块；`error` / `meta` 缺省即省略） */
  'tool/result': {
    turn: number;
    step: number;
    message: EventMessage;
    error?: ToolErrorIdentity;
    /** 工具自己的展示数据（回放能重建卡片）；形状由工具拥有 */
    meta?: unknown;
  };

  // ── log-only（16）──
  'turn/start': { turn: number };
  /**
   * 关闭该轮并给出结论
   *
   * `reason` 是四档**粗分**；说不细的放 `errorCode` —— 护栏的精确原因
   * （`max_total_tokens` / `max_wall_clock` / `consecutive_tool_failures`），或上游失败的类别。
   * 这与 dsh 的 `turn/end` 同形（它也是「粗 kind + error 细码」）。
   *
   * ⚠️ 精确原因**只能**落在这里：回答级的 `assistant/message.errorCode` 记的是「这条回答本身
   * 怎么了」（截断 / 过滤），而「这一轮为什么停」是**轮级事实** —— 护栏停下时每一步都是 ok，
   * 轮级结论在步级无处可落。
   */
  'turn/end': { turn: number; reason: TurnEndReason; errorCode?: string };
  /**
   * 一次**模型调用**开始（一步 = 一次模型调用 + 它触发的全部工具执行；工具不占步号）
   *
   * 工具执行没有自己的 `step/*` 行：它的块由 `tool/call` + `tool/result` 按 `callId` 重建，
   * 归属前面最近的那条本类型行。
   */
  'step/start': { turn: number; step: number };
  /**
   * 一步结束：只记**结论**（状态与细码）
   *
   * 起止时刻与耗时**不在这里**：本行的 `time` 列就是结束时刻，开始时刻在 `step/start` 的 `time` 列
   * （写入侧两处用的是同一个变量，逐毫秒相同；读侧一律走列，别再往 data 里存一份）。
   */
  'step/end': {
    turn: number;
    step: number;
    status: 'ok' | 'error' | 'aborted';
    errorCode: string | null;
  };
  'tool/call': { turn: number; step: number; callId: string; name: string; arguments: string };
  /**
   * 一次**没能正常结算**的上游调用（log-only）
   *
   * `reason` 说为什么没成，`retried` 说还有没有下一次 —— 两维分开，行自描述（终局行没有 `retried`）。
   */
  'assistant/call-failed': { turn: number; step: number; reason: CallFailedReason; retried?: true };
  'llm/retry': { turn: number; step: number; attempt: number; reason: string };
  'llm/retry-started': { turn: number; step: number; attempt: number };
  'request/header': {
    provider: string;
    model: string;
    thinking: boolean;
    maxTokens: number | null;
    tools: string[];
  };
  'request/context': { provider: string; model: string; contextWindow: number | null };
  'model/selection': { provider: string; model: string; failoverFrom: string | null };
  'session/title': { title: string; source: { kind: 'fallback' | 'llm' } };
  /**
   * 工具结果被裁剪的审计证据（log-only）。`shadowedRange` 只是位置标记、**不是区间**；
   * `shadowedSeqs` 才是真正被替换的集合；`shadowedTokenCount` 只算 payload 文本。
   */
  'compaction/prune': {
    turn: number;
    step: number;
    shadowedRange: { start: number; end: number };
    shadowedSeqs: number[];
    shadowedTokenCount: number;
  };
  /** 摘要事务开始（审计）：`step` 为 null —— 摘要不开步，发生在下一步 `step/start` 之前 */
  'compaction/start': { turn: number; step: null; triggerRatio: number };
  /** 摘要的审计证据：被遮蔽的集合、规模、那次调用的用量、失败码与截断标记 */
  'compaction/summary': {
    turn: number;
    step: null;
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
      /** 其中的思考 token（推理模型要它才看得出钱花在哪） */
      reasoningTokens?: number;
      estimated?: true;
    };
    errorCode: 'channel_error' | 'timeout' | 'empty_summary' | 'nothing_to_compact' | null;
    /** 输出被 `max_tokens` 截断（缺省即省略）；被砍掉的通常是末尾三节，信息永久丢失 */
    truncated?: true;
  };
  /** 摘要事务结束（审计）：成功带 `shadowedCount`，失败/中断带 `errorCode` / `aborted` */
  'compaction/end': {
    turn: number;
    step: null;
    shadowedCount: number;
    errorCode: string | null;
    aborted?: true;
    /** 失败/中断时的上游判别证据（为什么没成），用量在下面的 `summaryUsage` 上 */
    finishReason?: string | null;
    /** 失败/中断时**已经花掉的用量**：有它才有结算，也才看得见「白花了多少」 */
    summaryUsage?: {
      model: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      reasoningTokens?: number;
      estimated?: true;
    };
  };

  // ── 我们自己的（2）──
  /** 界面提示行（如「⚠️ 提示：免费额度已用完」）：**纯展示，绝不进模型上下文** */
  'app/notice': { text: string };
  /**
   * 一轮**在开轮批次就没开起来**
   *
   * 【它答的问题】日志里出现「有轮内行、没有 `turn/start`」时，「这一轮为什么没开起来」。
   * 开轮批次是唯一「先写再发」的批次，它的三个非确认出口都会让这一轮**既没有 `turn/start`
   * 也没有提问** —— 而轮内部的行（回答 / 工具结果）走的是另一条通道、照旧会落库。
   *
   * ⚠️ 只存**码**不存文案：措辞是展示层的决定（见 `TURN_BLOCKED_MESSAGE`），冻进日志的话
   * 改措辞就要改历史。
   */
  'app/turn-blocked': { turn: number; reason: TurnBlockedReason; errorCode?: string };
}

export type SessionEventData<T extends SessionEventType> = SessionEventDataMap[T];

/**
 * **上送形状**：客户端构造、归档队列上送、服务端校验，三处共用同一份
 *
 * ⚠️ 这里**没有 `seq`**：它由服务端在写入事务里分配，客户端既不填也不依赖它。
 * `turn` / `step` 也不在这里 —— 它们在 `data` 里面，服务端解析后写进**派生列**（07 §3.1 规则 3）。
 */
export interface SessionEventInput<T extends SessionEventType = SessionEventType> {
  /** 客户端生成的 ID，同时是幂等键 */
  id: string;
  type: T;
  /** 事件真实发生时刻（epoch 毫秒，**写入方给，服务端不覆盖**） */
  time: number;
  data: SessionEventData<T>;
  /** 仅 surface 行：并入语义（列是 `Json?`；形状与校验见 `surfaceOpColumn.ts`） */
  surfaceOp?: SurfaceOp;
  /** 仅 surface 行：本行引用 / 遮蔽的 seq 列表（`replace` 时是**真正的替换集合**） */
  sourceEventSeqs?: number[];
  /**
   * 未知类型能否安全跳过（07 §4 第 1 条：没标的行，读方遇到不认识的 `type` 必须**拒绝重建**）
   *
   * 我们自己的 `app/` 类型一律标 `true` —— 它们是纯展示 / 审计行（07 §3.2 逐类登记），跳过不会
   * 让重建出错；反过来不标，旧读方遇到将来新增的类型就会拒绝重建整个会话。
   */
  ignorable?: boolean;
  /**
   * 一次「发送动作」的幂等键（P0-5）：只给当轮**提问**那条带
   *
   * 撞 `(sessionId, clientRequestId)` 即认「同一次动作已着落过」⇒ 整批回滚 + 409（见 `turnOpening.ts` 的开轮事务）。
   */
  clientRequestId?: string;
}

/** 事件信封里除 `data` 之外的列（一行日志 → 纯数据） */
export interface SessionEvent<T extends SessionEventType = SessionEventType> {
  id: string;
  seq: number;
  /** 事件真实发生时刻（epoch 毫秒） */
  time: number;
  type: T;
  data: SessionEventData<T>;
  /** 仅 surface 行有值（列是 `Json?`，读回来的就是对象） */
  surfaceOp: SurfaceOp | null;
  /** 仅 surface 行有值：本行引用 / 遮蔽的 seq 列表 */
  sourceEventSeqs: number[] | null;
  ignorable: boolean;
  turn: number | null;
  step: number | null;
}

// ─────────────────────────────────────────────────────────────
// 4. 派生列：`turn` / `step` 只从 `data` 来（07 §3.1 规则 3）
// ─────────────────────────────────────────────────────────────

/**
 * 开轮批的**轮号占位**：写入器在写它的同一个事务里换成真实轮号（`assignTurnNumber`）
 *
 * 轮号只能从日志数出来且必须与写入同快照（调用方给不了）；`0` 在别处都非法 ⇒ 漏换会响亮地错。
 */
export const TURN_NUMBER_PENDING = 0;

/**
 * 从 `data` 解析出 `turn` / `step`（服务端在写入事务里调用；写入方不得独立填）
 *
 * 规则**没有例外**：`data` 里带坐标的取坐标，不带坐标的（`request/header`、`request/context`、
 * `model/selection`、`session/title`、`app/notice`）两列一律 null。
 *
 * 【为什么不需要 `type`】判据只看 `data` 里有没有那两个数字字段 —— 与事件类型无关。
 * 从前那个 `type` 形参在函数体里只被 `void type;` 丢掉（2026-10-12 删除）：留着它，
 * 读者会以为「派生规则按类型分叉」，而那是假的。
 */
export function deriveCoordinates(data: unknown): { turn: number | null; step: number | null } {
  const record = asRecord(data);
  if (!record) return { turn: null, step: null };
  const turn = toCount(record.turn);
  const step = toCount(record.step);
  return { turn, step };
}

// ─────────────────────────────────────────────────────────────
// 5. 校验（写入端点在落库前按这里判；形状不对一律**整条丢弃**，不做「部分可用」）
// ─────────────────────────────────────────────────────────────

/** 校验结果：`null` = 合法；否则是一句人能读懂的原因（进日志与埋点） */
export function validateEventData(type: SessionEventType, data: unknown): string | null {
  const record = asRecord(data);
  if (!record) return `${type} 的 data 必须是对象`;

  switch (type) {
    case 'system/message':
    case 'user/message':
    case 'assistant/message':
    case 'tool/result': {
      const coordinates = requireCoordinates(record);
      if (coordinates) return `${type} ${coordinates}`;
      const message = validateMessage(record.message);
      if (message) return `${type} ${message}`;
      if (type === 'user/message' && record.selection !== undefined) {
        const selection = asRecord(record.selection);
        if (!selection) return 'user/message 的 selection 必须是对象';
        if (typeof selection.quote !== 'string' || !selection.quote) return 'user/message 的 selection.quote 必填';
      }
      if (type === 'assistant/message' && record.usage !== undefined) {
        const usage = validateUsage(record.usage);
        if (usage) return `assistant/message ${usage}`;
      }
      if (type === 'assistant/message' && record.interrupted !== undefined && record.interrupted !== true) {
        return 'assistant/message 的 interrupted 只允许 true（缺省即省略）';
      }
      if (type === 'assistant/message' && record.errorCode !== undefined && typeof record.errorCode !== 'string') {
        return 'assistant/message 的 errorCode 只允许字符串（缺省即省略）';
      }
      if (type === 'tool/result') {
        const error = validateToolError(record);
        if (error) return `tool/result ${error}`;
      }
      return null;
    }

    case 'turn/start':
      return requireTurn(record);
    case 'turn/end':
      return requireTurn(record) ?? (isTurnEndReason(record.reason) ? null : 'turn/end 的 reason 非法');
    case 'step/start': {
      const base = requireCoordinates(record);
      return base ? `step/start ${base}` : null;
    }
    case 'step/end': {
      const base = requireCoordinates(record);
      if (base) return `step/end ${base}`;
      if (record.status !== 'ok' && record.status !== 'error' && record.status !== 'aborted') {
        return 'step/end 的 status 非法';
      }
      if (record.errorCode !== null && typeof record.errorCode !== 'string') return 'step/end 的 errorCode 非法';
      return null;
    }
    case 'tool/call': {
      const base = requireCoordinates(record);
      if (base) return `tool/call ${base}`;
      if (typeof record.callId !== 'string' || !record.callId) return 'tool/call 的 callId 必填';
      if (typeof record.name !== 'string' || !record.name) return 'tool/call 的 name 必填';
      if (typeof record.arguments !== 'string') return 'tool/call 的 arguments 必须是原始字符串';
      return null;
    }
    case 'assistant/call-failed': {
      const base = requireCoordinates(record);
      if (base) return `assistant/call-failed ${base}`;
      if (!isCallFailedReason(record.reason)) return 'assistant/call-failed 的 reason 非法';
      if (record.retried !== undefined && record.retried !== true) {
        return 'assistant/call-failed 的 retried 只允许缺省或 true';
      }
      return null;
    }
    case 'llm/retry':
    case 'llm/retry-started': {
      const base = requireCoordinates(record);
      if (base) return `${type} ${base}`;
      if (!isCount(record.attempt) || record.attempt < 1) return `${type} 的 attempt 必须是 ≥1 的整数`;
      if (type === 'llm/retry' && typeof record.reason !== 'string') return 'llm/retry 的 reason 必填';
      return null;
    }
    case 'request/header': {
      if (typeof record.provider !== 'string' || typeof record.model !== 'string')
        return 'request/header 缺 provider / model';
      if (typeof record.thinking !== 'boolean') return 'request/header 的 thinking 必填';
      if (!Array.isArray(record.tools)) return 'request/header 的 tools 必须是数组';
      return null;
    }
    case 'request/context': {
      if (typeof record.provider !== 'string' || typeof record.model !== 'string')
        return 'request/context 缺 provider / model';
      return null;
    }
    case 'model/selection': {
      if (typeof record.provider !== 'string' || typeof record.model !== 'string')
        return 'model/selection 缺 provider / model';
      return null;
    }
    case 'session/title': {
      if (typeof record.title !== 'string') return 'session/title 的 title 必填';
      const source = asRecord(record.source);
      if (!source || (source.kind !== 'fallback' && source.kind !== 'llm')) return 'session/title 的 source.kind 非法';
      return null;
    }
    case 'app/turn-blocked': {
      const turn = requireTurn(record);
      if (turn) return `app/turn-blocked ${turn}`;
      if (!isTurnBlockedReason(record.reason)) return 'app/turn-blocked 的 reason 非法';
      if (record.errorCode !== undefined && typeof record.errorCode !== 'string') {
        return 'app/turn-blocked 的 errorCode 必须是字符串';
      }
      return null;
    }
    case 'app/notice':
      return typeof record.text === 'string' && record.text ? null : 'app/notice 的 text 必填';
    case 'compaction/start': {
      const base = requireTurnWithNullStep(record, 'compaction/start');
      if (base) return base;
      if (typeof record.triggerRatio !== 'number' || !Number.isFinite(record.triggerRatio) || record.triggerRatio <= 0 || record.triggerRatio > 1) {
        return 'compaction/start 的 triggerRatio 必须是 (0, 1] 的数';
      }
      return null;
    }
    case 'compaction/end': {
      const base = requireTurnWithNullStep(record, 'compaction/end');
      if (base) return base;
      if (!isCount(record.shadowedCount)) return 'compaction/end 的 shadowedCount 必须是 ≥0 的整数';
      if (record.errorCode !== null && typeof record.errorCode !== 'string') {
        return 'compaction/end 的 errorCode 必须是字符串或 null';
      }
      if (record.aborted !== undefined && record.aborted !== true) return 'compaction/end 的 aborted 只允许 true';
      if (record.finishReason !== undefined && record.finishReason !== null && typeof record.finishReason !== 'string') {
        return 'compaction/end 的 finishReason 必须是字符串或 null';
      }
      const endUsage = record.summaryUsage;
      if (endUsage !== undefined) {
        if (typeof endUsage !== 'object' || endUsage === null) return 'compaction/end 的 summaryUsage 必须是对象';
        const usage = endUsage as Record<string, unknown>;
        if (typeof usage.model !== 'string') return 'compaction/end.summaryUsage.model 必须是字符串';
        for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens']) {
          if (!isCount(usage[field])) return `compaction/end.summaryUsage.${field} 必须是 ≥0 的整数`;
        }
        if (usage.reasoningTokens !== undefined && !isCount(usage.reasoningTokens)) {
          return 'compaction/end.summaryUsage.reasoningTokens 必须是 ≥0 的整数';
        }
        if (usage.estimated !== undefined && usage.estimated !== true) {
          return 'compaction/end.summaryUsage.estimated 只允许 true';
        }
      }
      return null;
    }
    case 'compaction/summary': {
      const base = requireTurnWithNullStep(record, 'compaction/summary');
      if (base) return base;
      if (!isCount(record.startSeq) || !isCount(record.endSeq)) {
        return 'compaction/summary 的 startSeq / endSeq 必须是 ≥0 的整数';
      }
      const seqs = record.shadowedSeqs;
      if (!Array.isArray(seqs) || seqs.length === 0 || !seqs.every((seq) => isCount(seq))) {
        return 'compaction/summary 的 shadowedSeqs 必须是非空整数数组';
      }
      if (!isCount(record.summarizedTurns) || !isCount(record.summarizedMessages) || !isCount(record.shadowedTokenCount)) {
        return 'compaction/summary 的 summarizedTurns / summarizedMessages / shadowedTokenCount 必须是 ≥0 的整数';
      }
      const usage = asRecord(record.summaryUsage);
      if (!usage) return 'compaction/summary 的 summaryUsage 必须是对象';
      if (typeof usage.model !== 'string' || !usage.model) return 'compaction/summary 的 summaryUsage.model 必填';
      for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens']) {
        if (!isCount(usage[key])) return `compaction/summary 的 summaryUsage.${key} 必须是 ≥0 的整数`;
      }
      if (usage.estimated !== undefined && usage.estimated !== true) {
        return 'compaction/summary 的 summaryUsage.estimated 只允许 true';
      }
      if (record.errorCode !== null && !COMPACTION_SUMMARY_ERRORS.includes(record.errorCode as never)) {
        return 'compaction/summary 的 errorCode 非法';
      }
      if (record.truncated !== undefined && record.truncated !== true) {
        return 'compaction/summary 的 truncated 只允许 true（缺省即省略）';
      }
      return null;
    }
    case 'compaction/prune': {
      const base = requireCoordinates(record);
      if (base) return `compaction/prune ${base}`;
      const range = asRecord(record.shadowedRange);
      if (!range) return 'compaction/prune 的 shadowedRange 必须是对象';
      if (!isCount(range.start) || !isCount(range.end)) {
        return 'compaction/prune 的 shadowedRange.start / end 必须是 ≥0 的整数';
      }
      const seqs = record.shadowedSeqs;
      if (!Array.isArray(seqs) || seqs.length === 0 || !seqs.every((seq) => isCount(seq))) {
        return 'compaction/prune 的 shadowedSeqs 必须是非空整数数组';
      }
      if (!isCount(record.shadowedTokenCount)) return 'compaction/prune 的 shadowedTokenCount 必须是 ≥0 的整数';
      return null;
    }
    default: {
      // 类型是合并可扩展的：不认识的类型由调用方按 `ignorable` 决定（这里不判）
      return null;
    }
  }
}

/**
 * 一行的解析结果
 *
 * 【为什么不是 `SessionEvent | null`】丢弃是**常态**（Prisma 的 `Date`、坏 JSON、字段类型不对都会走到这里），
 * 而「为什么丢」是排查时唯一有用的信息。原因字符串**只从各自唯一的校验处取**（`validateEventData` 等），
 * 这里只负责传递，不另造一套措辞。
 */
type SessionEventParseResult = { ok: true; event: SessionEvent } | { ok: false; reason: string };

/**
 * 解析一行 `AskSessionEvent`（读取端点 / 客户端 / 探针共用）
 *
 * 形状不对 → `{ ok: false, reason }`：调用方**丢弃并告警**，而不是把坏行喂进投影。
 *
 * ⚠️ 原因必须**带出来**：校验器本来就返回原因（`validateEventData` 的每个分支都写了措辞），
 * 从前这里用 `!== null` 把它扔掉，告警只能带主键 —— 等于把唯一的线索丢了。
 */
export function parseSessionEventRow(raw: unknown): SessionEventParseResult {
  const input = asRecord(raw);
  if (!input) return { ok: false, reason: '不是对象（null / 数组 / 原始值都不是一行事件）' };

  if (typeof input.id !== 'string' || !input.id) return { ok: false, reason: 'id 必须是非空字符串' };
  if (!isCount(input.seq)) return { ok: false, reason: 'seq 必须是非负整数' };
  if (!isSessionEventType(input.type)) return { ok: false, reason: `type 不在登记表里：${String(input.type)}` };
  if (!isCount(input.time)) return { ok: false, reason: 'time 必须是毫秒整数' };

  // `data` 在传输里是 JSON 字符串（库里也是字符串）：两端共用一份解析
  const rawData = input.data;
  const data = typeof rawData === 'string' ? safeJsonParse(rawData) : rawData;
  // 解析不出值要单独报：否则「半截 JSON」会被下一句报成「缺 turn」，指的是错的地方
  if (typeof rawData === 'string' && data === null) {
    return { ok: false, reason: 'data 是 JSON 字符串但解析不出值（不是合法 JSON）' };
  }
  const dataError = validateEventData(input.type, data);
  if (dataError !== null) return { ok: false, reason: `data 不合法：${dataError}` };

  const surface = resolveSurfaceOp(input);
  if (!surface) return { ok: false, reason: 'surfaceOp 与事件类型不一致（surface 四类必须有 op，其余类型必须没有）' };

  const event = {
    id: input.id,
    seq: input.seq,
    time: input.time,
    type: input.type,
    data: data as SessionEventData<SessionEventType>, // data由json字符串转成对象
    surfaceOp: surface.surfaceOp, // 收成 'append' | 'replace' | null，并做双向一致性判定（是不是 surface 类型 ⟺ 有没有 surfaceOp）
    sourceEventSeqs: toSeqList(input.sourceEventSeqs), //  JSON 字符串 → 数组，且要求「项全是整数 且 至少一项」才给数组
    ignorable: input.ignorable === true, // 严格收敛，"true" / 1 都不算
    turn: isCount(input.turn) ? input.turn : null, // 非法/缺失 → 置 null，不丢行
    step: isCount(input.step) ? input.step : null, // 非法/缺失 → 置 null，不丢行
  } as SessionEvent;

  return { ok: true, event };
}

/**
 * 一批**原始行** → 事件形状（形状不对的行**丢弃并告警**）
 *
 * 【为什么必须只有一份实现】所有读取方要守的是同一条纪律：一行坏数据进了投影就会污染整段历史，
 * 而丢掉之后配对校验会发现缺口并降级 —— 两条路的终点都是「不把错内容发出去」。
 * 各写一份就会在「什么算坏行」上分叉，于是**界面看到的**与**模型看到的**在坏行处不一致
 * （读取方共 6 处：三条服务端读端点、投影装配、浏览器装配、后台列表）。
 *
 * 【为什么要在这里折算 `time`】库里是 `DateTime`（`Date`），线上是毫秒整数。
 * 统一在这一层折算，调用方直接把 Prisma 行或 JSON 行丢进来即可，
 * 不必各自抄一遍 `{ ...row, time: row.time.getTime() }`（那正是原来 4 处的写法）。
 */
export function parseSessionEventRows(rawRows: readonly unknown[]): SessionEvent[] {
  const events: SessionEvent[] = [];
  for (const raw of rawRows) {
    const parsed = parseSessionEventRow(withMillisTime(raw));
    // 告警只带主键 + 原因：把整行（可能含一份很长的 `data`）打出来只会淹掉日志
    if (parsed.ok) events.push(parsed.event);
    else console.warn('[Ask Session] 丢弃一行形状不对的事件:', asRecord(raw)?.id ?? raw, '原因:', parsed.reason);
  }
  return events;
}

/** `Date` → 毫秒；本来就不是 `Date` 的原样返回（线上形状是整数） */
function withMillisTime(raw: unknown): unknown {
  const record = asRecord(raw);
  if (!record) return raw;
  return record.time instanceof Date ? { ...record, time: record.time.getTime() } : record;
}

// ─────────────────────────────────────────────────────────────
// 7. 小工具（模块内共用；不导出未用到的东西）
// ─────────────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function toCount(value: unknown): number | null {
  return isCount(value) ? value : null;
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function toSeqList(value: unknown): number[] | null {
  const parsed = typeof value === 'string' ? safeJsonParse(value) : value;
  if (!Array.isArray(parsed)) return null;
  const seqs = parsed.filter((item): item is number => isCount(item));
  return seqs.length === parsed.length && seqs.length > 0 ? seqs : null;
}

function requireTurn(record: Record<string, unknown>): string | null {
  return isCount(record.turn) ? null : '缺 turn';
}

/** `compaction/*` 的坐标：`turn` 必填，`step` **必须**为 null（摘要不开步） */
function requireTurnWithNullStep(record: Record<string, unknown>, type: string): string | null {
  if (!isCount(record.turn)) return `${type} 缺 turn`;
  if (record.step !== null) return `${type} 的 step 必须为 null（摘要不开步）`;
  return null;
}

/** 摘要失败码的合法枚举（`/compact` 走的也是同一套） */
const COMPACTION_SUMMARY_ERRORS = ['channel_error', 'timeout', 'empty_summary', 'nothing_to_compact'] as const;

function requireCoordinates(record: Record<string, unknown>): string | null {
  if (!isCount(record.turn)) return '缺 turn';
  if (!isCount(record.step)) return '缺 step';
  return null;
}

function isTurnEndReason(value: unknown): value is TurnEndReason {
  return value === 'completed' || value === 'max_steps' || value === 'aborted' || value === 'error';
}

function isTurnBlockedReason(value: unknown): value is TurnBlockedReason {
  return value === 'surface_unavailable' || value === 'surface_rejected' || value === 'user_aborted';
}

function isCallFailedReason(value: unknown): value is CallFailedReason {
  return value === 'user_cancelled' || (UPSTREAM_ERROR_CLASSES as readonly unknown[]).includes(value);
}

function validateMessage(value: unknown): string | null {
  const message = asRecord(value);
  if (!message) return '的 message 必须是对象';
  if (typeof message.id !== 'string' || !message.id) return '的 message.id 必填';
  if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') {
    return '的 message.role 非法';
  }
  if (!Array.isArray(message.content)) return '的 message.content 必须是数组';
  for (const block of message.content) {
    const invalid = validateContentBlock(block);
    if (invalid) return `的内容块非法：${invalid}`;
  }
  return validateSource(message.source);
}

function validateContentBlock(value: unknown): string | null {
  const block = asRecord(value);
  if (!block) return '不是对象';
  switch (block.type) {
    case 'text':
    case 'reasoning':
      return typeof block.text === 'string' ? null : `${String(block.type)} 块缺 text`;
    case 'tool-call':
      if (typeof block.id !== 'string' || !block.id) return 'tool-call 缺 id';
      if (typeof block.name !== 'string' || !block.name) return 'tool-call 缺 name';
      return typeof block.arguments === 'string' ? null : 'tool-call 的 arguments 必须是原始字符串';
    case 'tool-result':
      if (typeof block.toolCallId !== 'string' || !block.toolCallId) return 'tool-result 缺 toolCallId';
      if (block.footnote !== undefined && typeof block.footnote !== 'string') {
        return 'tool-result 的 footnote 必须是字符串';
      }
      return Array.isArray(block.content) ? null : 'tool-result 的 content 必须是数组';
    default:
      return `未知类型 ${String(block.type)}`;
  }
}

/**
 * 来源校验：只认「我们会写的」那些 `kind`，**但未知 `kind` 一律放行**
 *
 * 放行是有意的（07 §3.3 义务 1）：`kind` 词汇表是合并可扩展的，写死会让将来新增的种类
 * 神秘地写不进去。真正需要拦的是「字段全缺」这种明显拼错的行。
 */
function validateSource(value: unknown): string | null {
  const source = asRecord(value);
  if (!source) return '的 message.source 必须是对象';
  switch (source.kind) {
    case 'user':
      return null;
    case 'plugin':
      if (typeof source.plugin !== 'string' || !source.plugin) return '的 source.plugin 必填';
      if (source.form === 'snapshot' && !Array.isArray(source.sections)) return '的 form=snapshot 必须带 sections';
      if (source.form === 'notice' && typeof source.summary !== 'string') return '的 form=notice 必须带 summary';
      return null;
    case 'model':
      if (typeof source.provider !== 'string' || typeof source.model !== 'string')
        return '的 source 缺 provider / model';
      return null;
    case 'tool':
      return typeof source.callId === 'string' && source.callId ? null : '的 source.callId 必填';
    default:
      return null;
  }
}

function validateUsage(value: unknown): string | null {
  const usage = asRecord(value);
  if (!usage) return '的 usage 必须是对象';
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens']) {
    if (!isCount(usage[key])) return `的 usage.${key} 必须是 ≥0 的整数`;
  }
  if (usage.reasoningTokens !== undefined && !isCount(usage.reasoningTokens)) {
    return '的 usage.reasoningTokens 必须是 ≥0 的整数（缺省即省略）';
  }
  if (usage.estimated !== undefined && usage.estimated !== true) {
    return '的 usage.estimated 只允许 true（缺省即省略）';
  }
  return null;
}

function validateToolError(record: Record<string, unknown>): string | null {
  if (record.error === undefined) return null;
  const error = asRecord(record.error);
  if (!error) return '的 error 必须是对象';
  if (typeof error.name !== 'string' || typeof error.code !== 'string') return '的 error 缺 name / code';
  return null;
}

// ─────────────────────────────────────────────────────────────
// 8. 失败类型（会话记录读不出 / 写不进）
// ─────────────────────────────────────────────────────────────

/**
 * 会话记录**读不出 / 写不进**时的专用错误
 *
 * 【为什么单独一个类】界面要把它与「网络中断」分开措辞：这个错误意味着**本轮没有发出请求**，
 * 用户该做的是重试，而不是去查模型配置（本轮没发请求，也就没有额度预扣需要释放）。
 *
 * 【谁抛】
 * - 写侧：**开轮批次**（`turn/start` + 选区块 + 提问）瞬时失败 + 本轮**还没花过钱** → fail-closed
 *   （见 `docs/topics/划词问答agent/06-…` §5.6）。只有这一个写入点会抛它：轮**内部**的行
 *   （回答 / 工具结果）失败只补投、不中止，那些时刻钱已经花过了；
 * - 读侧：历史读不出来就不能发请求 —— 发出去的历史是残缺的，下一轮装配会缺一轮，
 *   前缀缓存与事实一起崩，还不如让用户重试一次。
 */
export class SurfaceUnavailableError extends Error {
  constructor(message = '会话记录未能保存，本轮没有发出请求。请检查网络后重试') {
    super(message);
    this.name = 'SurfaceUnavailableError';
  }
}
