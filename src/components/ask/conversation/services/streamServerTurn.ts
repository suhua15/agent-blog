import type {
  TurnDeltaChannel,
  TurnMetaFrame,
  TurnStepSnapshot,
} from '@/agent/stream/frames';
import type { StreamUsageAtom } from '@/agent/prompt/prompt';
import { parseNDJSONStream } from '@/agent/stream/parseNDJSON';
import { createClientGeneratedId } from '@/agent/events/steps';
import { classifySendFailure, type SendFailureHandling } from './sendFailure';

/**
 * 铸一次**发送动作**的请求幂等键（P0-5）：一次「点发送」一个，随请求体上送，撞键即 409
 * 必须客户端铸（服务端代铸等于每次都是新键）；同一动作的重发复用同一个键，
 * 改内容再发或失败后再点一次都是**新动作** ⇒ 铸新键。
 */
export function createClientRequestId(): string {
  return createClientGeneratedId();
}

/**
 * 铸一条**会话身份**（§M8 措施 2）：一次「新对话」一个，客户端先有、服务端在开轮事务里随建行落库。
 * ⚠️ 必须是**严格 UUID** 形态（服务端按 `CLIENT_SESSION_ID_PATTERN` 校验：不存在的 id 过了形状校验才可能被建行）
 * —— `createClientGeneratedId` 两条路径都出这个形态；且与请求键**不能同值**（服务端 400）。
 */
export function createClientSessionId(): string {
  return createClientGeneratedId();
}

/** 服务端轮次帧流所需的上下文与回调 */
export interface StreamServerTurnParams {
  sessionId: string;
  text: string;
  /** 本次「发送动作」的幂等键（`createClientRequestId()` 铸）。**必填**：漏传等于这次没有幂等保护 */
  clientRequestId: string;
  /**
   * 本轮选区：引用原文与所处小节标题
   *
   * 服务端据此取文章正文**定位选区所属小节**，并把选区落进 `user/message` 的
   * `selection`（`quote` / `heading`）。⚠️ 章节名由服务端复核，客户端给的那份只当兜底；
   * 正文片段**不传也不预注入**（需要正文时由模型用 `read_current_article_section` 按需读）。
   */
  quote?: string;
  heading?: string;
  /**
   * 当前文章**主键**（可缺省）：**首轮**建会话行时用它关联文章（列表与检索读那三列）；续聊不读它
   */
  articleId?: string;
  signal: AbortSignal;
  /**
   * 服务端**已受理**这一轮：HTTP 200 到了 —— `handleAskStream` 的次序是「写开轮批 → 建流 → 返回 Response」，
   * 所以响应一到就已落库（灰圈淡出挂它；用 `done` 帧判会变成「回答完成」，那是另一件事）。
   */
  onAccepted?: () => void;
  /**
   * 流式开始时下发一次的路由结果（meta 帧整帧透传）
   *
   * `displayName` 用于气泡上的模型名，`model` 作它的兜底（`displayName || model`）——
   * 圆环不再按模型查窗口（分母是会话预算，与模型无关）。
   */
  onMeta: (meta: TurnMetaFrame) => void;
  /** 追加增量：`channel` 区分正文 / 思考，`stepIndex` 指它属于哪一步 */
  onDelta: (text: string, channel: TurnDeltaChannel, stepIndex: number) => void;
  /** 步快照（`step` / `tool` 帧）：同一 id 会来多次（running → 终态），按 id / 步号合并 */
  onStep?: (step: TurnStepSnapshot) => void;
  /** live 状态行（`status` 帧：重试 / 换通道的一句话） */
  onStatus?: (text: string) => void;
  /** 设置 usage atom */
  onUsage: (atom: StreamUsageAtom) => void;
  /** 更新额度（剩余 token / 服务端额度状态码） */
  onQuota: (remaining: number, code?: string) => void;
  /** 服务端 ack 最终 messageId，替换临时 ID；errorCode 为本轮结束原因（P0-10，正常为 null） */
  onDone: (messageId: string, errorCode?: string | null) => void;
  /**
   * 这一轮**没被受理**（HTTP 非 200 ⇒ 开轮事务整笔回滚）：`handling` 是共用分类表给出的处置
   * （撤掉本地那一对 / 挂失败态、可不可以重发同一次动作）。
   */
  onRejected: (rejection: StreamRejection) => void;
  /** 流**中途**的错误帧（已受理之后的故障 ⇒ 半轮，不是发送失败）：追加提示文本 */
  onError: (message: string, code?: string) => void;
}

/** 一次「没被受理」的发送：原因 + 共用分类表给出的处置（两个客户端消费同一份判定） */
export interface StreamRejection {
  message: string;
  /** 服务端下发的机器码（归属 403/404 这类响应没有码） */
  code?: string;
  handling: SendFailureHandling;
}

/**
 * 免费路径：向服务端发起一轮流式问答（发请求 + 轮次帧分发）
 *
 * - POST /api/ask/sessions/:id/stream
 * - 响应体由 `parseNDJSONStream` 逐行 JSON 解析，按帧 type 字段分发到上层回调
 */
export async function streamServerTurn(params: StreamServerTurnParams): Promise<void> {
  const {
    sessionId,
    text,
    clientRequestId,
    quote,
    heading,
    articleId,
    signal,
    onAccepted,
    onMeta,
    onDelta,
    onStep,
    onStatus,
    onUsage,
    onQuota,
    onDone,
    onRejected,
    onError,
  } = params;

  const res = await fetch(`/api/ask/sessions/${sessionId}/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // `clientRequestId`（P0-5）：服务端在开轮批里认领它，同一次动作重发 ⇒ 409
    // `articleId`：会话行还不存在时（首轮）用它关联文章（slug 只用于页面 URL，不进请求体）
    body: JSON.stringify({ content: text, quote, heading, clientRequestId, articleId }),
    signal,
  });

  if (!res.ok) {
    const errorText = await res.text();
    let message = `请求失败 (${res.status})`;
    let code: string | undefined;
    let serverRetryable: boolean | undefined;
    try {
      const parsed = JSON.parse(errorText);
      if (parsed.error) message = parsed.error;
      else if (parsed.message) message = parsed.message;
      if (typeof parsed.code === 'string') code = parsed.code;
      if (typeof parsed.retryable === 'boolean') serverRetryable = parsed.retryable;
    } catch {
      // 非 JSON 响应体（框架给的 HTML 错误页）⇒ 用状态码文案；code 留空，由分类表按状态码兜底
    }
    onRejected({ message, code, handling: classifySendFailure({ code, serverRetryable, status: res.status }) });
    return;
  }

  // 到这里就是「已受理」（判据是 HTTP 200，不是第一个帧）：先报，再读流
  onAccepted?.();

  if (!res.body) {
    throw new Error('无法读取响应流');
  }

  await parseNDJSONStream(res.body, {
    onFrame: (frame) => {
      const f = frame as { type: string };
      switch (f.type) {
        case 'meta':
          onMeta(frame as TurnMetaFrame);
          break;
        case 'delta': {
          const d = frame as { text: string; channel?: TurnDeltaChannel; stepIndex?: number };
          // 老服务端的帧没有 channel / stepIndex：按正文、步号 1 兜住（跨版本只影响 live 轨迹）
          onDelta(d.text, d.channel ?? 'text', d.stepIndex ?? 1);
          break;
        }
        case 'step':
        case 'tool': {
          const s = frame as { step?: TurnStepSnapshot };
          if (s.step) onStep?.(s.step);
          break;
        }
        case 'status': {
          const s = frame as { text?: string };
          if (s.text) onStatus?.(s.text);
          break;
        }
        case 'usage':
          onUsage((frame as { atom: StreamUsageAtom }).atom);
          break;
        case 'quota': {
          const q = frame as { remaining: number; code?: string };
          onQuota(q.remaining, q.code);
          break;
        }
        case 'done': {
          const d = frame as { messageId?: string; errorCode?: string | null };
          // errorCode 透传给上层：length_truncated 要提示「回答被截断」（P0-10）
          if (d.messageId) onDone(d.messageId, d.errorCode ?? null);
          break;
        }
        case 'error': {
          const e = frame as { message: string; code?: string };
          onError(e.message, e.code);
          break;
        }
      }
    },
  });
}
