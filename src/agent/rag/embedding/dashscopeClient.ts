import type { EmbeddingInputKind } from '@/agent/rag/embedding/input';

export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: readonly string[], kind: EmbeddingInputKind): Promise<number[][]>;
}

export type EmbeddingFailureCode =
  | 'key_invalid'
  | 'host_unreachable'
  | 'timeout'
  | 'bad_response'
  | 'rate_limited'
  | 'server_error';

export class EmbeddingRequestError extends Error {
  constructor(
    readonly code: EmbeddingFailureCode,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'EmbeddingRequestError';
  }
}

export interface DashScopeClientOptions {
  baseUrl: string;
  model: string;
  dimensions: number;
  apiKey: string;
  /** 请求超时；建索引 8 秒，查询 3 秒。 */
  timeoutMs?: number;
  /** 是否在 429 / 5xx 时重试一次；查询侧传 false。 */
  retry?: boolean;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 500;
const MAX_RETRY_JITTER_MS = 250;

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseEmbeddingResponse(
  payload: unknown,
  expectedCount: number,
  dimensions: number,
): number[][] {
  const record = readRecord(payload);
  if (record === null || 'code' in record) {
    throw new EmbeddingRequestError('bad_response', 'embedding 响应不是成功结构');
  }

  const data = record.data;
  if (!Array.isArray(data) || data.length !== expectedCount) {
    throw new EmbeddingRequestError('bad_response', 'embedding 返回条数不符');
  }

  const byIndex = new Map<number, number[]>();
  for (const item of data) {
    const row = readRecord(item);
    if (row === null) {
      throw new EmbeddingRequestError('bad_response', 'embedding 条目不是对象');
    }

    const index = row.index;
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= expectedCount ||
      byIndex.has(index)
    ) {
      throw new EmbeddingRequestError('bad_response', 'embedding index 不合法');
    }

    const embedding = row.embedding;
    if (!Array.isArray(embedding) || embedding.length !== dimensions) {
      throw new EmbeddingRequestError('bad_response', 'embedding 维度不符');
    }
    if (embedding.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      throw new EmbeddingRequestError('bad_response', 'embedding 含非法数值');
    }

    byIndex.set(index, embedding);
  }

  const vectors: number[][] = [];
  for (let index = 0; index < expectedCount; index += 1) {
    const vector = byIndex.get(index);
    if (vector === undefined) {
      throw new EmbeddingRequestError('bad_response', 'embedding 缺少 index');
    }
    vectors.push(vector);
  }
  return vectors;
}

function isRetryable(error: EmbeddingRequestError): boolean {
  return error.code === 'rate_limited' || error.code === 'server_error';
}

function sleep(milliseconds: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, milliseconds);
  return promise;
}

/** 创建 DashScope 兼容 embeddings 客户端；Key 只进 Authorization，不进日志。 */
export function createDashScopeClient(options: DashScopeClientOptions): EmbeddingProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retry = options.retry ?? false;

  async function requestOnce(texts: readonly string[]): Promise<number[][]> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(options.baseUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: options.model,
          dimensions: options.dimensions,
          input: texts,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const code =
          response.status === 401 || response.status === 403
            ? 'key_invalid'
            : response.status === 429
              ? 'rate_limited'
              : response.status >= 500
                ? 'server_error'
                : 'bad_response';
        throw new EmbeddingRequestError(
          code,
          `embedding 请求失败，HTTP ${response.status}`,
          response.status,
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new EmbeddingRequestError('bad_response', 'embedding 响应不是 JSON');
      }
      return parseEmbeddingResponse(payload, texts.length, options.dimensions);
    } catch (error) {
      if (error instanceof EmbeddingRequestError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw new EmbeddingRequestError('timeout', 'embedding 请求超时');
      }
      throw new EmbeddingRequestError('host_unreachable', 'embedding 端点不可达');
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    model: options.model,
    dimensions: options.dimensions,
    async embed(texts, kind) {
      void kind; // 当前 query/document 同模型；保留参数供非对称向量以后使用
      if (texts.length === 0) return [];

      let lastError: unknown;
      const attempts = retry ? 2 : 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          return await requestOnce(texts);
        } catch (error) {
          lastError = error;
          if (
            attempt + 1 >= attempts ||
            !(error instanceof EmbeddingRequestError) ||
            !isRetryable(error)
          ) {
            break;
          }
          await sleep(RETRY_DELAY_MS + Math.floor(Math.random() * MAX_RETRY_JITTER_MS));
        }
      }
      throw lastError;
    },
  };
}
