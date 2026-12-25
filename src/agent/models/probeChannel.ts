import {
  classifyUpstreamError,
  type UpstreamErrorClass,
} from '@/agent/upstream/upstreamClassify';

/** 探测请求的等待上限：只要拿到响应头就够，不消费正文 */
export const PROBE_CHANNEL_TIMEOUT_MS = 15_000;

export interface ProbeChannelParams {
  apiKey: string;
  apiModel: string;
  /** 已按 provider 缺省解析过的基地址（与真实调用同一口径） */
  baseUrl: string;
  /** 注入点：探针把等待压到毫秒级用 */
  timeoutMs?: number;
}

/** 连通性结论：成功只看响应头；失败带上可展示的原因与上游正文片段 */
export type ProbeChannelResult =
  | {
      ok: true;
      httpStatus: number;
      latencyMs: number;
      model: string;
      endpoint: string;
    }
  | {
      ok: false;
      httpStatus?: number;
      latencyMs: number;
      errorClass?: UpstreamErrorClass;
      message: string;
      detail?: string;
      endpoint: string;
    };

/**
 * 用真实调用同形状的请求探一次上游：只要 HTTP 200 + SSE 响应头就算连通
 *
 * 只读响应头、立刻收掉正文 ⇒ 不等待生成完成（长思考模型不会误判超时），消耗也远小于一次真实问答。
 */
export async function probeChannel(params: ProbeChannelParams): Promise<ProbeChannelResult> {
  const timeoutMs = params.timeoutMs ?? PROBE_CHANNEL_TIMEOUT_MS;
  const endpoint = `${params.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.apiModel,
        messages: [{ role: 'user', content: 'ping' }],
        stream: true,
        max_tokens: 16,
      }),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      const info = classifyUpstreamError(response.status, detail);
      return {
        ok: false,
        httpStatus: response.status,
        latencyMs,
        errorClass: info.errorClass,
        message: info.userFacingMessage,
        detail: detail.slice(0, 300),
        endpoint,
      };
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      const detail = await response.text().catch(() => '');
      return {
        ok: false,
        httpStatus: response.status,
        latencyMs,
        message: `上游返回 HTTP ${response.status}，但不是 SSE 流`,
        detail: (detail || contentType || '无 content-type').slice(0, 300),
        endpoint,
      };
    }

    // 只验连通：立刻收掉正文，不读取、不等待首个 token
    try {
      await response.body?.cancel();
    } catch {
      // 关闭连接失败不影响「已经连通」这个结论
    }

    return {
      ok: true,
      httpStatus: response.status,
      latencyMs,
      model: params.apiModel,
      endpoint,
    };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    if (controller.signal.aborted) {
      return {
        ok: false,
        latencyMs,
        errorClass: 'timeout',
        message: `连接超时（${timeoutMs / 1000} 秒内没有响应）`,
        endpoint,
      };
    }

    const cause = error instanceof Error ? error.cause : undefined;
    const causeMessage = cause instanceof Error ? `（${cause.message}）` : '';
    return {
      ok: false,
      latencyMs,
      errorClass: 'transport_error',
      message: `连接失败：${error instanceof Error ? error.message : String(error)}${causeMessage}`,
      endpoint,
    };
  } finally {
    clearTimeout(timer);
  }
}
