/**
 * 上游错误分类与人话映射
 */

/**
 * 上游错误类别的值域（**唯一来源**：类型由它派生，事件校验也读它）
 *
 * 有状态码的由 `classifyUpstreamError` 判；没状态码的三档由各自的构造器判（墙钟 / 连接 / 池子）。
 */
export const UPSTREAM_ERROR_CLASSES = [
  /** 欠费：402，或 429 + 欠费关键词 */
  'insufficient_quota',
  /** 429 限流（非欠费） */
  'rate_limited',
  /** 401 / 403：Key 失效或被停用（**后台配置问题**，与上游 5xx 不是一类） */
  'auth_failed',
  /** 上游 5xx */
  'server_error',
  /** 400 + 上下文关键词：本轮上下文超出模型窗口（用户有事可做：压缩 / 开新会话） */
  'context_overflow',
  /** 我们自己的**墙钟上界**到了（不是上游状态码，`httpStatus: 0`） */
  'timeout',
  /** **没有 HTTP 往返**：连接断 / fetch 抛错 / SSE 解析炸（`httpStatus: 0`） */
  'transport_error',
  /** 池子解析不到通道（后台删了 / 停用 / baseUrl 错）：请求**没发出去**，不可重试 ⇒ 换通道 */
  'channel_unavailable',
  /** 其它 4xx / 未识别 */
  'unknown',
] as const;
export type UpstreamErrorClass = (typeof UPSTREAM_ERROR_CLASSES)[number];

export interface UpstreamErrorInfo {
  errorClass: UpstreamErrorClass;
  httpStatus: number;
  retryable: boolean;
  userFacingMessage: string;
}

/**
 * 「单个上游请求的墙钟上界到了」的构造处：不走 `classifyUpstreamError`，因为没有上游状态码（记 0）。
 * ⚠️ 与「用户主动停止」严格分开：那条走 `aborted`，这条走 `error` + `errorClass: 'timeout'`
 * —— 混用会让界面把「上游太慢」显示成「你按了停止」。
 */
export function buildUpstreamTimeoutError(): UpstreamErrorInfo {
  return {
    errorClass: 'timeout',
    httpStatus: 0,
    retryable: true, // 慢 ≠ 坏：同一条通道再试一次完全可能成功（也因此不熔断通道）
    userFacingMessage: '模型响应超时（已等待超过时限），回答可能不完整，可重试',
  };
}

/**
 * 「与上游的连接断了」的构造处（**没有 HTTP 响应**可用，记 0）
 *
 * 与上游 5xx 分开：那是服务端给的答复，这连答复都没拿到 —— 排查方向不同（网络 / 连通性）。
 */
export function buildUpstreamTransportError(): UpstreamErrorInfo {
  return {
    errorClass: 'transport_error',
    httpStatus: 0,
    retryable: true, // 抖动型故障：同一条通道再试一次完全可能成功
    userFacingMessage: '与模型服务的连接中断，回答可能不完整，可重试',
  };
}

/**
 * 「池子解析不到这条通道」的构造处（请求**没发出去**，记 0）
 *
 * 不可重试：条目不在了，同一条通道再试几次也还是不在 ⇒ 让 failover 换下一条。
 */
export function buildChannelUnavailableError(): UpstreamErrorInfo {
  return {
    errorClass: 'channel_unavailable',
    httpStatus: 0,
    retryable: false,
    userFacingMessage: '模型通道不可用（配置可能已变更），请稍后再试',
  };
}

const INSUFFICIENT_QUOTA_KEYWORDS = [
  'insufficient_quota',
  'quota',
  'balance',
  'arrearage',
  '欠费',
  '余额不足',
];

const CONTEXT_OVERFLOW_KEYWORDS = [
  'context length',
  'context_length',
  'maximum context',
  'max context',
  'too many tokens',
  'reduce the length',
  '上下文长度',
  '输入过长',
];

export function classifyUpstreamError(status: number, rawBody: string): UpstreamErrorInfo {
  const lowerBody = rawBody.toLowerCase();

  // 1. 明确的欠费（402 状态码）
  if (status === 402) {
    return {
      errorClass: 'insufficient_quota',
      httpStatus: status,
      retryable: false,
      userFacingMessage: '免费通道上游余额不足，已临时停用，请稍后再试',
    };
  }

  // 2. 鉴权失败（401 / 403）
  if (status === 401 || status === 403) {
    return {
      errorClass: 'auth_failed',
      httpStatus: status,
      retryable: false,
      userFacingMessage: '模型通道鉴权失败，请联系站长',
    };
  }

  // 3. 429 状态码：区分限流与上游欠费
  if (status === 429) {
    const isQuotaIssue = INSUFFICIENT_QUOTA_KEYWORDS.some((keyword) => lowerBody.includes(keyword));
    if (isQuotaIssue) {
      return {
        errorClass: 'insufficient_quota',
        httpStatus: status,
        retryable: false,
        userFacingMessage: '免费通道上游余额不足，已临时停用，请稍后再试',
      };
    }
    return {
      errorClass: 'rate_limited',
      httpStatus: status,
      retryable: true,
      userFacingMessage: '当前提问人数较多，通道已达请求频率上限，请稍后再试',
    };
  }

  // 4. 上下文超模型窗口（400 + 关键词）：必须与兜底话术分开 —— 这一档用户有事可做（压缩 / 开新会话）
  if (status === 400 && CONTEXT_OVERFLOW_KEYWORDS.some((keyword) => lowerBody.includes(keyword))) {
    return {
      errorClass: 'context_overflow',
      httpStatus: status,
      retryable: false,
      userFacingMessage: '本轮上下文超出模型窗口：先压缩这段对话，或开个新会话再问',
    };
  }

  // 5. 上游服务端错误（5xx）
  if (status >= 500) {
    return {
      errorClass: 'server_error',
      httpStatus: status,
      retryable: true,
      userFacingMessage: `模型上游服务响应异常 (${status})，请稍后重试`,
    };
  }

  // 6. 其他未知异常
  return {
    errorClass: 'unknown',
    httpStatus: status,
    retryable: false,
    userFacingMessage: `模型上游响应异常 (${status})`,
  };
}

// ============================================================
// finish_reason 六态语义（P0-10）
// ============================================================

/**
 * 上游 `finish_reason` 的完整枚举（DeepSeek 官方 API 文档口径）
 *
 * ⚠️ **`aborted` 同名不同义的坑**（本项目「借来的术语必须先核对含义」规范的又一实例）：
 *
 * - `assistant/message` 的 `interrupted`（只在真被中断时才出现）= **用户主动点了停止** —— 前端意图
 * - `finish_reason: 'aborted'`      = **上游把生成中断了** —— 可能是服务端原因，未必是用户
 *
 * 两者**绝不能互相赋值**。混用会让后台审计把「上游中断」当成「用户中断」，把责任算错。
 * 因此 `assistant/message.interrupted` 只由客户端断开 / 主动 stop 决定，**不由此枚举推导**。
 */
export type FinishReason =
  /**
   * 模型**正常答完**（上游给的原始值是 `stop`）—— 我们自己的词汇一律用 `completion`：
   * `stop` 是上游对「命中停止符 / 停止序列」的叫法，与我们关心的「答完了 / 用户点了停止」不是一回事。
   */
  | 'completion'
  /** 达到 max_tokens 上限被截断（是我们设的上限，必须让用户知道） */
  | 'length'
  /** 内容被安全策略过滤（content 通常为空） */
  | 'content_filter'
  /** 模型要求调用工具 —— P0 阶段属意外，P1 起是 Agent 循环的**启动信号** */
  | 'tool_calls'
  /** 上游推理系统资源不足而中断 —— 可重试的基础设施故障 */
  | 'insufficient_system_resource'
  /** 生成被上游中断（⚠️ 与 `interrupted`（用户主动停止）同名不同义，见上） */
  | 'aborted'
  /** 上游返回了未识别的值 */
  | 'unknown';

/** `finish_reason` 的分类结论：决定落库角色、错误码与是否值得重试 */
export interface FinishReasonInfo {
  /** 归一化后的结束原因 */
  reason: FinishReason;
  /** 本轮是否算「模型正常给出回答」（仅 completion / length 为真） */
  isNormalCompletion: boolean;
  /** 是否值得重试（P1 自动重试的判定依据） */
  isRetryable: boolean;
  /** 落库时写入 `assistant/message` / `step/end` 的 `errorCode`；正常完成为 null */
  errorCode: string | null;
  /** 面向用户的人话；由调用方兜底时为 null */
  userMessage: string | null;
}

/**
 * 上游 `finish_reason` 的**原始值** → 我们自己的词汇（唯一映射处）：`stop` → `completion`
 * （上游说的是「命中了停止符」；我们关心的是「模型正常答完」—— ⚠️ 别与「用户点了停止」混）
 */
const FINISH_REASON_BY_UPSTREAM_VALUE: Record<string, FinishReason> = {
  stop: 'completion',
  length: 'length',
  content_filter: 'content_filter',
  tool_calls: 'tool_calls',
  insufficient_system_resource: 'insufficient_system_resource',
  aborted: 'aborted',
};

/** 我们自己的七个停因（= 上表的值 + `unknown`）：用来让归一化**幂等**，见 `toFinishReason` */
const OUR_FINISH_REASONS = new Set<string>([...Object.values(FINISH_REASON_BY_UPSTREAM_VALUE), 'unknown']);

/**
 * 把上游原始值归一化成 `FinishReason`
 *
 * - 空值 → `null`，表示**完全没收到** finish_reason（流中断 / 用户中止）
 * - 上游值 → 按上表换成我们的词汇
 * - **已经是我们的词汇**（`LoopModelCallResult.finishReason` 交出来的就是它）→ 原样返回：本函数**幂等**
 * - 其他 → `'unknown'`（保留原始值到日志，便于按真实流量收敛枚举）
 *
 * ⚠️ **「没收到」与「收到未知值」是两回事**，不要合并处理：前者通常是中断（可重试），
 * 后者说明上游协议变了（需要人工看日志）。
 * ⚠️ 幂等这条是 2026-10-16 实测补的：驱动拿归一化后的 `'completion'` 再喂一次，被洗成 `'unknown'`，
 * 于是「正常答完」的轮在库里写着 `unknown_finish_reason`（当时靠同名的 `tool_calls` 才没被发现）。
 */
export function toFinishReason(raw: string | null | undefined): FinishReason | null {
  if (!raw) return null;
  const mapped = FINISH_REASON_BY_UPSTREAM_VALUE[raw];
  if (mapped) return mapped;
  return OUR_FINISH_REASONS.has(raw) ? (raw as FinishReason) : 'unknown';
}

/**
 * `finish_reason` 六态分类（P0-10）
 *
 * | finish_reason                | isNormalCompletion | isRetryable | errorCode                    |
 * |------------------------------|--------------------|-------------|------------------------------|
 * | `stop`（→ `completion`）      | ✅                  | ❌           | `null`                       |
 * | `length`                     | ✅（有内容即正常）    | ❌           | `length_truncated`           |
 * | `content_filter`             | ❌                  | ❌           | `content_filtered`           |
 * | `tool_calls`                 | ✅（循环的启动信号）  | ❌           | `null`                       |
 * | `insufficient_system_resource` | ❌                | ✅           | `insufficient_system_resource` |
 * | `aborted`                    | ❌                  | ❌           | `aborted`                    |
 * | 未收到（`null`）              | ❌                  | ✅           | `null`                       |
 *
 * ⚠️ **`length` 的 `isNormalCompletion` 为 true，但它仍带 errorCode**：
 * 内容有效所以该落 assistant，但「被 max_tokens 截断」必须能与正常 `completion` 区分，
 * 否则前端无法提示「回答被截断」，用户会以为回答本来就长这样。
 *
 * ⚠️ **不要拿 `isRetryable` 去决定「空回答是否自动重试」**：P0 阶段空回答一律不自动重试
 * （理由见 docs/topics/划词问答agent/免费路径/03-已实施项设计稿.md §P0-3）。它只服务于
 * P1 的「网络超时 / 5xx / 429 自动重试」判定。
 */
export function classifyFinishReason(reason: string | null | undefined): FinishReasonInfo {
  const normalized = toFinishReason(reason);

  switch (normalized) {
    case 'completion':
      return {
        reason: 'completion',
        isNormalCompletion: true,
        isRetryable: false,
        errorCode: null,
        userMessage: null,
      };

    case 'length':
      return {
        reason: 'length',
        isNormalCompletion: true, // 有内容就算正常回答，只是被我们设的上限截断了
        isRetryable: false, // 重试还会再撞同一个上限
        errorCode: 'length_truncated',
        userMessage: '回答达到长度上限被截断，可要求「继续」',
      };

    case 'content_filter':
      return {
        reason: 'content_filter',
        isNormalCompletion: false,
        isRetryable: false, // 重试会再被拦
        errorCode: 'content_filtered',
        userMessage: '内容被安全策略拦截，换个问法再试',
      };

    case 'tool_calls':
      return {
        reason: 'tool_calls',
        // 2026-10-16（第二期批 2）：免费路径现在**总是**声明 `tools`，工具调用是循环的**启动信号**。
        // 「P0 请求体没带 tools，模型不该要求调工具」那个前提已随自费路径删除、随循环落地而消失。
        isNormalCompletion: true,
        isRetryable: false,
        errorCode: null,
        userMessage: null,
      };

    case 'insufficient_system_resource':
      return {
        reason: 'insufficient_system_resource',
        isNormalCompletion: false,
        isRetryable: true, // 可重试的基础设施故障
        errorCode: 'insufficient_system_resource',
        userMessage: '模型服务繁忙，请稍后重试',
      };

    case 'aborted':
      return {
        reason: 'aborted',
        isNormalCompletion: false,
        isRetryable: false,
        // ⚠️ 这里的 'aborted' 是 errorCode 字符串，语义为「上游中断」；
        //    与 `interrupted`（用户主动停止）不是一回事，不要互相赋值。
        errorCode: 'aborted',
        userMessage: '生成被上游中断，请重试',
      };

    case 'unknown':
      return {
        reason: 'unknown',
        isNormalCompletion: false,
        isRetryable: false,
        errorCode: 'unknown_finish_reason',
        userMessage: '模型返回了未识别的结束原因，请重试',
      };

    default:
      // normalized === null：完全没收到 finish_reason（流中断 / 用户中止）。
      // 不在此处断言具体原因，交给调用方结合 aborted / upstreamError 裁决。
      return {
        reason: 'unknown',
        isNormalCompletion: false,
        isRetryable: true,
        errorCode: null,
        userMessage: null,
      };
  }
}
