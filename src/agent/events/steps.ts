/**
 * Agent 步骤轨迹的公共抽象（两路共用）
 *
 * 【它解决什么】
 * 免费路径的 loop 跑在**服务端**，它必须把「每一步」变成一种数据结构，好让前端的轨迹时间线
 * 与后台回放共用同一份形状。本模块就是那个**唯一的数据形状**：循环把它序列化成轮次帧（NDJSON 编码）下发。
 *
 * 【为什么 ID 由客户端生成】
 * 归档通道是**重试队列**，而重试必然带来「写成功了但响应丢了 → 再写一次」的重复风险。
 * 让浏览器自己生成 ID 并把消息与步骤都用它当主键，服务端就能靠主键冲突把重复写入变成幂等操作 ——
 * 不需要额外的幂等表，也不需要「先查再写」（那是 TOCTOU）。
 *
 * 【本模块的边界】
 * - 纯数据 + 纯函数：**不 import `prisma` / `next/server`**，不碰 `document`，不读时钟，不发请求。
 *   它是 `lib/agent/common/` 下的模块，浏览器与服务端共同 import（见该目录的摆放规则）。
 * - 只描述「一步是什么」，不决定「发去哪里、失败怎么办」—— 那是各调用方（装配 / 下发）的事。
 */

import type { ModelOutputBlock } from '@/agent/loop/modelOutput';

/** 步骤种类：一次模型调用，或一次工具执行 */
export type AgentStepKind = 'model' | 'tool';

/**
 * 步骤状态
 *
 * `running` 是唯一的非终态；`ok` / `error` / `aborted` 一旦写入**不得回退**成 `running`
 * （否则刷新页面时轨迹会倒着长，见 `steps/route.ts` 的原子更新条件）。
 */
export type AgentStepStatus = 'running' | 'ok' | 'error' | 'aborted';

export const AGENT_STEP_KINDS: readonly AgentStepKind[] = ['model', 'tool'];

export const AGENT_STEP_STATUSES: readonly AgentStepStatus[] = ['running', 'ok', 'error', 'aborted'];

/** 各类上界（服务端按同一份常量校验，客户端按同一份常量截断） */
export const AGENT_STEP_LIMITS = {
  /**
   * 一次 run 最多**多少次模型调用**（= 步数；工具执行不占步号）
   *
   * 【2026-11-15 由 9 提到 12】9 步实测几乎不拦人（dev.db 87 轮只有 1 轮撞 `max_steps`，
   * 现工具集下最深 4 步），提到 12 是为长文 / 跨文章多读几段留余量；尾部仍固定占 2 步
   * （`loopStopPolicy.resolveTailPlan`），因此可用工具轮 = 10。
   *
   * 【必须与墙钟同批调】`loopGuards.maxWallClockMs` 同步 120s → 180s：真实延迟下
   * 12 步在 120s 里跑不完，只抬步数等于把「撞步数」换成「撞墙钟」。
   *
   * 【口径与尾部两条硬约束】步数只数模型调用，工具执行不占步号（2026-09-27 起；此前是
   * 「模型步 + 工具步混编」）；尾部两步是乐观收尾（`tools` 还声明着）+ 兜底强制作答（摘掉 `tools`）。
   * **放宽的是轮次，不是钱**：每次调用都重发全部上下文，真正封顶花费的是累计 token。
   */
  maxStepsPerRun: 12,
  /** 工具入参上限（字符） */
  toolArgumentsMaxChars: 2000,
  /**
   * 工具出参**载荷**上限（字符）
   *
   * 它同时兜住两处：轨迹里的工具结果（`AgentStepEvent.toolResult`，落成 `tool/result` 事件的 `tool-result` 块），以及回填给模型的载荷本体。
   * ⚠️ 模型实际读到的那条消息 = 本上界 + 不可信信封的固定开销（抬头 + 纪律 + 定界符 + 脚注，约 250 字符）。
   * 信封**故意不参与这个截断**：一旦把它一起截，`<<<END …>>>` 就可能被切掉，
   * 围栏不闭合会让标记之后的全部内容落到「围栏之外」，比多花这 250 字符糟得多。
   */
  toolResultMaxChars: 4000,
  /**
   * 【2026-10-09 删掉了两条内容上限】`modelContentMaxChars`（200,000）与 `reasoningContentMaxChars`（16,000）
   *
   * 它们只作用于**运行中快照**（落库那份一直是全量），所以既不省库、也不省审计体积 ——
   * 唯一实际效果是「流式看到半截（还带一句截断标记），刷新又变全量」。
   * 正文那档的注释自己写着取值「必须盖过单次调用的现实上限」，即设计目标是**永不触发**；
   * 真触发时只会改写模型原话，并让分段装配的尾部定位偏小（表现为答案尾部重复渲染）。
   *
   * 单步产出的上界由上游 `max_tokens` 给（思考 32,768 / 非思考 8,192）—— **模型产出不由我们改写**。
   * 别再加回来：要压运行中快照的体积，正确的手段是改它的发送形态，不是砍内容。
   * ⚠️ 2026-10-12（额度模型 M3）：写入侧的 `surfacePayloadMaxChars` / `surfaceBatchMaxBytes`
   * 与那个批量归档端点一并删除 —— 事件现在只由服务端自己写，没有「客户端提交的字节」要拦。
   */
  /**
   * 单页最多返回多少行（键集分页的页大小）
   *
   * 2000 行 × 每行均值 243 字符 ≈ 0.5M 字符 ≈ 0.7 MB/页 —— 浏览器与 Node 都无压力，
   * 十亿级的小会话也只需几十次往返。单响应有界靠它；**会话总量不设闸**（2026-10-12 撤销，
   * 理由见 `readModels.ts` 取数函数的头注）。
   */
  surfaceRowsPageMax: 2000,
  /** 错误码与模型代号的最大长度 */
  maxErrorCodeChars: 64,
  maxToolNameChars: 100,
  maxModelChars: 100,
} as const;

/**
 * 一次 run 里**各模型步正文之间的分隔符**
 *
 * 【谁写它、谁读它】读模型把同一轮的多条 `assistant/message` 拼成一条回答时用它相接
 * （`sessionProjection.ts` 的 `turn.answer`）；`assistantSegments.ts` 定位尾部时必须
 * **把它一起算进已解释的长度**，否则尾部起点会偏小 `分隔符长度 × (段数 − 1)`。
 *
 * 【为什么放在这个模块】它是写入侧与读模型**共用的一份约定**（与 `CLIENT_GENERATED_ID_PATTERN`
 * 同一条理由）—— 两处各写一遍 `'\n\n'`，改了一边另一边就静默失配：
 * 「答案结尾被重复渲染」那个 bug 的成因正是「消费方不知道生产方插了分隔符」。
 *
 * ⚠️ 它**只管模型步之间**：`blocksToText` 里同一条消息**内部**多个文本块之间的 `'\n\n'`
 * 是另一回事（每条 assistant 消息现在最多一个 `text` 块），不要合并成一个常量。
 */
export const MODEL_STEP_TEXT_SEPARATOR = '\n\n';

/**
 * 记录 ID 的合法形态（事件行的 `message.id`、`step/*` 事件的 `id`、轨迹的 `userMessageId`）
 *
 * ⚠️ 2026-10-12（额度模型 M3）起写入侧**不再有客户端提交**：这些 ID 由服务端
 * `createClientGeneratedId()` 生成、随事件一起落库，入口校验器（`isClientGeneratedId`）与
 * 客户端归档通道的冲突码（`ARCHIVE_CONFLICT_CODE`）一并删除。这条规则只留作**字符集契约**
 * —— `assistantSegments.ts` 合成的那个 ID 也按它的取值域。
 */
export const CLIENT_GENERATED_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** 单步轨迹事件（服务端循环把它序列化成 `step` / `tool_call` / `tool_result` 帧下发） */
export interface AgentStepEvent {
  /** 步骤 ID，客户端生成，同时是幂等键 */
  id: string;
  /** run 锚点：本轮 user 消息的 ID（同一个客户端生成的 ID） */
  userMessageId: string;
  /**
   * run 内**模型调用序号**，从 1 开始
   *
   * ⚠️ 它数是**模型调用**，不是「动作」：一次模型调用请求的工具执行**不占新号**，
   * 它们与那条回答同属这一步（`tool/call` / `tool/result` 的坐标就是这里）。
   * 这与 dsh 同形 —— 一步 = 一次模型调用 + 它触发的全部工具执行，
   * 所以「步闭合（有 `step/end`）⇒ 这一步的事实已全部落库」这条判据才成立。
   */
  stepIndex: number;
  /**
   * **同一步内的排序序号**：0 = 该步的模型产出本身，1..k = 它请求的工具执行（按模型给的顺序）
   *
   * 只用于渲染排序，**不是坐标** —— 工具执行的真实坐标是 `step/tool/call` 事件里的同一个
   * `stepIndex`；这里再给一个序号，是因为模型产出与它的工具块**共享同一个 `stepIndex`**，
   * 单靠 `stepIndex` 排不出「先正文、后工具块」的次序。
   *
   * ⚠️ 两个生产者各算一份、只在**同一个数组内部**比较：实时那一路（流式装配）按追加顺序
   * 计数，刷新那一路（`sessionProjection`）按日志行序计数。**不要跨生产者比较它的数值。**
   */
  orderInStep: number;
  /**
   * 本轨迹所属的**上级步 ID**
   *
   * `kind='tool'` 时 = 它所属的那次模型调用的步 ID（同一步里可以并列多个工具调用，
   * 只有它才表达得出「这个工具块挂在哪次模型调用下面」）；`kind='model'` 时为 null。
   */
  parentStepId?: string | null;
  kind: AgentStepKind;
  status: AgentStepStatus;
  /** kind="tool" 时的工具名 */
  toolName?: string | null;
  /** 工具入参（JSON 字符串） */
  toolArguments?: string | null;
  /** 工具取回的**载荷原文**（信封不落库：围栏是「给模型看的措辞」，不是工具的输出） */
  toolResult?: string | null;
  /** kind="model" 时的模型代号 */
  model?: string | null;
  /**
   * kind="model" 时本步产出的**有序内容块**（思考 + 正文，按增量到达次序）
   *
   * 它同时是两件事的唯一记录：
   * ① 「这一步哪几个字是哪一次调用说的」—— 回答正文（`turn.answer`）是所有模型步 text 块
   *    首尾相接的一整段，`outputTokens` 是计数、反推不出字符偏移，没有它刷新后就切不出分段点；
   * ② **真实时序**：思考与正文交错时，次序就写在数组里（从前是一个 `reasoningContent` 加一个
   *    `modelContent`、按「先想完再说」固定拼接，交错会被压平）。
   *
   * ⚠️ 思考块**不是回答的一部分**：绝不进回答正文、绝不回灌给模型，只作展示与审计。
   * `kind="tool"` 时为**空数组**。
   */
  contentBlocks: ModelOutputBlock[];
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** 本步输出里**思考**占的 token（上游 `completion_tokens_details.reasoning_tokens`；不报该字段的上游恒 0） */
  reasoningTokens?: number | null;
  latencyMs?: number | null;
  /** 错误码，取自 `classifyFinishReason` / `classifyUpstreamError` */
  errorCode?: string | null;
  /** ISO 时间串：开始时刻 */
  startedAt: string;
  /** ISO 时间串：结束时刻（`running` 时为 null） */
  finishedAt?: string | null;
}

/**
 * 渲染排序：先按**步号**（模型调用序号），再按**步内序号**（模型产出在前、它的工具块按调用顺序在后）
 *
 * 【为什么必须有一个共用比较器】两个地方要按真实时序排同一批轨迹
 * （实时那一路的 `assistantSegments`、刷新那一路的 `sessionProjection`）。
 * 各写一份 `left.stepIndex - right.stepIndex` 就漏掉了「同一步里的工具块」——
 * 它们与模型产出**共享步号**，只比步号会让排序退化成「看运气」。
 */
export function compareStepOrder(left: AgentStepEvent, right: AgentStepEvent): number {
  if (left.stepIndex !== right.stepIndex) return left.stepIndex - right.stepIndex;
  // 缺字段的是免费路径的历史帧（线上 JSON 表达不了「必填」）：缺就当 0，
  // 不让它变成 NaN 把整批排序搅乱
  return (left.orderInStep ?? 0) - (right.orderInStep ?? 0);
}

/**
 * 生成一个记录 ID（事件行的主键、`message.id`、`step/*` 的 `id`）
 *
 * `randomUUID` 只在**安全上下文**可用（https / localhost）—— 局域网 http 调试时它是 undefined，
 * 所以这里保留一条 `getRandomValues` 兜底路径，避免「换个地址调试就崩」。
 *
 * ⚠️ **拿不到密码学随机源时必须抛错，绝不允许继续执行**：
 * 若两个函数都缺失却仍往下走，`bytes` 会保持全零，本函数将**稳定返回同一个常量 ID**
 * （`00000000-0000-4000-8000-000000000000`）。后果不是「ID 不好看」，而是：
 * 同一会话里第一条之后的每一条都撞主键 → 被写入器判成「重投」→ **静默丢弃**。
 * 一个假的唯一 ID 比一次响亮的失败危险得多，所以这里宁可抛错。
 */
export function createClientGeneratedId(): string {
  const webCrypto = globalThis.crypto;

  if (typeof webCrypto?.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }

  if (typeof webCrypto?.getRandomValues !== 'function') {
    throw new Error('当前环境没有可用的密码学随机源（crypto.getRandomValues），无法生成唯一 ID');
  }

  // 兜底：手工组装 UUID v4 形态（仅用于 ID，不用于任何安全用途）
  const bytes = new Uint8Array(16);
  webCrypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 按上界截断一个文本字段
 *
 * 按**码点**（`Array.from`）而不是 UTF-16 码元切分 —— 否则会在 emoji / 生僻字中间劈开，
 * 存进库就是半个字符。截断发生时会补一个省略号，让读者知道这里被砍过。
 */
export function truncateStepField(
  value: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  const codePoints = Array.from(value);
  if (codePoints.length <= maxChars) {
    return { text: value, truncated: false };
  }
  const kept = maxChars > 1 ? codePoints.slice(0, maxChars - 1).join('') : '';
  return { text: `${kept}…`, truncated: true };
}

/** 大整数收敛：只接受有限非负数，其余（undefined / null / NaN / 负数）一律为 null */
export function toOptionalCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/**
 * 错误码归一化：只接受小写下划线形态
 *
 * 不做「已知错误码白名单」是刻意的 —— 上游协议会变（`finish_reason` 已经出现过未知值），
 * 白名单会把新错误码静默吞掉；限制字符集与长度即可，既能挡脏数据又不会丢新情况。
 */
export function normalizeErrorCode(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  if (value.length > AGENT_STEP_LIMITS.maxErrorCodeChars) return null;
  return /^[a-z0-9_]+$/.test(value) ? value : null;
}

/**
 * 构造一步「工具执行」的轨迹事件
 *
 * 与模型步共用一个 `stepIndex` 序号轴（混编），因此**必须显式给出 `parentStepId`** ——
 * 否则并列的工具调用与相邻的模型调用在序号上无法区分。
 */
export function buildToolStepEvent(params: {
  stepId: string;
  userMessageId: string;
  /** 所属模型调用的步号（工具执行不占新号，见 `AgentStepEvent.stepIndex`） */
  stepIndex: number;
  /** 同一步内的排序序号（1..k，按模型给的调用顺序） */
  orderInStep: number;
  parentStepId: string | null;
  toolName: string;
  status: AgentStepStatus;
  startedAt: string;
  toolArguments?: string | null;
  toolResult?: string | null;
  latencyMs?: number | null;
  errorCode?: string | null;
  finishedAt?: string | null;
}): AgentStepEvent {
  return {
    id: params.stepId,
    userMessageId: params.userMessageId,
    stepIndex: params.stepIndex,
    orderInStep: params.orderInStep,
    parentStepId: params.parentStepId ?? null,
    kind: 'tool',
    status: params.status,
    toolName: params.toolName,
    // 工具步没有「模型产出块」：内容块是模型步的形状，这里恒为空数组
    contentBlocks: [],
    toolArguments: params.toolArguments
      ? truncateStepField(params.toolArguments, AGENT_STEP_LIMITS.toolArgumentsMaxChars).text
      : null,
    toolResult: params.toolResult
      ? truncateStepField(params.toolResult, AGENT_STEP_LIMITS.toolResultMaxChars).text
      : null,
    latencyMs: toOptionalCount(params.latencyMs),
    errorCode: params.errorCode ?? null,
    startedAt: params.startedAt,
    finishedAt: params.finishedAt ?? null,
  };
}

/**
 * 构造一步「模型调用」的轨迹事件
 *
 * 单跳链路（第 2 步）与多步循环（第 3 步）产出的都是这一种形状 —— 前端时间线因此不必
 * 等循环落地才能开始接真实数据。循环状态机就位后，调用方从组件挪进 loop 驱动，形状不变。
 *
 * ⚠️ 内容**不截断**：上界由上游 `max_tokens` 给，事件体积由归档闸以「拒收」兜底
 * （理由见 `AGENT_STEP_LIMITS` 里那条 2026-10-09 的说明）。
 */
export function buildModelStepEvent(params: {
  stepId: string;
  userMessageId: string;
  stepIndex: number;
  /** 同一步内的排序序号：模型产出恒为 0（工具块排在它后面，见 `AgentStepEvent.orderInStep`） */
  orderInStep: number;
  model: string;
  status: AgentStepStatus;
  startedAt: string;
  finishedAt?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  latencyMs?: number | null;
  errorCode?: string | null;
  /** 本步产出的有序内容块（思考 + 正文，按到达次序）；不传即空数组 */
  contentBlocks?: readonly ModelOutputBlock[];
}): AgentStepEvent {
  return {
    id: params.stepId,
    userMessageId: params.userMessageId,
    stepIndex: params.stepIndex,
    orderInStep: params.orderInStep,
    kind: 'model',
    status: params.status,
    model: params.model,
    contentBlocks: (params.contentBlocks ?? []).map((block) => ({ ...block })),
    inputTokens: toOptionalCount(params.inputTokens),
    outputTokens: toOptionalCount(params.outputTokens),
    latencyMs: toOptionalCount(params.latencyMs),
    errorCode: params.errorCode ?? null,
    startedAt: params.startedAt,
    finishedAt: params.finishedAt ?? null,
  };
}
