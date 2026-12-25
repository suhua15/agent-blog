/**
 * NDJSON 流式解析器（读侧）
 *
 * 逐行 JSON，支持跨 chunk buffer 粘包。与 `frames.ts` 的 `formatNDJSON`（写侧）对称，
 * 两端共同定义了轮次帧流的线上形态（NDJSON）。服务端序列化用 formatNDJSON 逐行写入，
 * 客户端用本函数逐行读回。
 *
 * 协议形态：每条帧独占一行 JSON + '\n'。最后一行如果没有换行，解析器会等下一个 chunk 再拼。
 */
export interface ParseNDJSONCallbacks {
  /** 每帧一次回调 —— JSON.parse 后的对象，类型校验交给调用方 */
  onFrame: (frame: unknown) => void;
  /** 可选：记录无法 JSON.parse 的原始行（默认静默忽略） */
  onErrorLine?: (rawLine: string, error: unknown) => void;
}

export async function parseNDJSONStream(
  body: ReadableStream<Uint8Array>,
  callbacks: ParseNDJSONCallbacks,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const frame = JSON.parse(trimmed);
        callbacks.onFrame(frame);
      } catch (err) {
        callbacks.onErrorLine?.(trimmed, err);
      }
    }
  }
}
