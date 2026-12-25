import type { StreamUsageAtom } from '@/agent/prompt/prompt';
import type { AgentStepEvent } from '@/agent/events/steps';

/**
 * 免费路径的 **轮次帧流**（NDJSON 编码；服务端 → 浏览器，💰 本路径独有）
 *
 * 每条帧独占一行 JSON，`type` 是判别字段；解析端在
 * `components/ask/conversation/services/streamServerTurn.ts`。
 * 自费路径不走这套帧（浏览器直连 SSE），它只共用原子的形状 `StreamUsageAtom`（在 `prompt.ts`）。
 */
/** 轮次帧统一的 type 字段枚举 */
export type TurnFrameType = 'meta' | 'delta' | 'step' | 'tool' | 'status' | 'usage' | 'quota' | 'done' | 'error';

/** 增量属于哪条通道：`text` 进回答正文，`reasoning` 进思考块（绝不混进正文） */
export type TurnDeltaChannel = 'text' | 'reasoning';

/**
 * meta 帧 —— 流式开始时由服务端下发一次
 * 告知客户端本次会话的 sessionId 和模型展示名
 */
export interface TurnMetaFrame {
  /** 帧类型标识 */
  type: 'meta';
  /** 服务端创建的持久化会话 ID */
  sessionId: string;
  /** 模型的内部标识（如 "deepseek-chat"） */
  model: string;
  /** 模型的前端展示名（如 "deepseek-v3"） */
  displayName: string;
}

/**
 * 步快照：live 版 `AgentStepEvent`
 *
 * 少了 `userMessageId`（live 时由客户端挂在正在流的那条消息项上）与 `contentBlocks`
 * （live 的内容由 `delta` 帧累积，合并规则复用服务端的 `appendModelOutputDelta`）。
 */
export type TurnStepSnapshot = Omit<AgentStepEvent, 'userMessageId' | 'contentBlocks'>;

/**
 * delta 帧 —— 流式过程中高频下发（每个上游增量一次）
 *
 * 带 `channel` 与 `stepIndex`：客户端据此把片段记到对应步的 `contentBlocks` 上，
 * 并让思考走思考块、正文进回答。
 */
export interface TurnDeltaFrame {
  /** 帧类型标识 */
  type: 'delta';
  /** 增量片段（UTF-8 解码后的文本） */
  text: string;
  /** 这一片是正文还是思考 */
  channel: TurnDeltaChannel;
  /** 它属于哪一次模型调用（步号，从 1 起） */
  stepIndex: number;
}

/** step 帧 —— **模型步**的快照（`running` 时开帧，`step_finished` 时补终态） */
export interface TurnStepFrame {
  /** 帧类型标识 */
  type: 'step';
  /** 该步此刻的完整快照（客户端按 `kind` + `stepIndex` 合并） */
  step: TurnStepSnapshot;
}

/** tool 帧 —— **工具步**的快照（`tool_started` 时开帧，`tool_settled` 时补结果） */
export interface TurnToolFrame {
  /** 帧类型标识 */
  type: 'tool';
  /** 该工具步此刻的完整快照（客户端按 `id` 合并） */
  step: TurnStepSnapshot;
}

/**
 * status 帧 —— 一句话解释「现在在等什么」（重试 / 换通道）
 *
 * 只解释**沉默**：下一次 `delta`、`step` 或 `done` 到来即作废（客户端负责清掉）。
 */
export interface TurnStatusFrame {
  /** 帧类型标识 */
  type: 'status';
  /** 展示给用户的一句话（不含错误码；原因仍只在事件日志里） */
  text: string;
}

/**
 * usage 帧 —— 流式结束前下发一次
 * 携带 token 用量、延迟、花费等元数据
 */
export interface TurnUsageFrame {
  /** 帧类型标识 */
  type: 'usage';
  /** 用量/延迟/花费元数据 */
  atom: StreamUsageAtom;
}

/**
 * quota 帧 —— 流式过程中按需下发
 * 告知客户端当前剩余免费额度，额度耗尽时 code 为 "exhausted"
 */
export interface TurnQuotaFrame {
  /** 帧类型标识 */
  type: 'quota';
  /** 额度状态：normal 正常，exhausted 已耗尽 */
  code: 'normal' | 'exhausted';
  /** 剩余可用 token 数 */
  remaining: number;
}

/**
 * done 帧 —— 流式正常结束时下发
 * 携带服务端持久化的 messageId，用于替换客户端临时占位 ID
 */
export interface TurnDoneFrame {
  /** 帧类型标识 */
  type: 'done';
  /** 服务端持久化的 assistant 消息 ID（替换客户端临时的 role_序号 占位） */
  messageId: string;
  /**
   * 本轮结束时的错误码（P0-10）
   *
   * 有内容但非正常结束时会带上具体原因，前端据此提示：
   * - `length_truncated` —— 被 max_tokens 截断，提示「回答被截断」（**必须与正常 stop 区分**）
   * - `unexpected_tool_call` / `content_filtered` 等
   *
   * 正常结束（`stop`）为 `null`。
   */
  errorCode?: string | null;
}

/**
 * error 帧 —— 流式过程中发生服务端错误时下发
 * 客户端收到后在 assistant 消息末尾追加 ⚠️ 提示块
 */
export interface TurnErrorFrame {
  /** 帧类型标识 */
  type: 'error';
  /** 错误码：quota_exhausted 额度耗尽 / model_unavailable 模型不可用 / upstream_error 上游异常 */
  code: 'quota_exhausted' | 'model_unavailable' | 'upstream_error';
  /** 给用户看的错误提示文案 */
  message: string;
}

/**
 * 轮次帧联合类型 —— 解析器按 type 字段分支处理
 * 每条帧独占一行 JSON，格式见 formatNDJSON
 */
export type TurnFrame =
  | TurnMetaFrame
  | TurnDeltaFrame
  | TurnStepFrame
  | TurnToolFrame
  | TurnStatusFrame
  | TurnUsageFrame
  | TurnQuotaFrame
  | TurnDoneFrame
  | TurnErrorFrame;

/**
 * 将帧对象序列化为 NDJSON（单行 JSON 加换行符）
 * 服务端流式响应的每一帧都调此函数编码后写入响应流
 */
export function formatNDJSON(frame: TurnFrame): string {
  return JSON.stringify(frame) + '\n';
}
