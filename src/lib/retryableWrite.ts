/**
 * 写失败的共用判据与重试循环。
 * ⚠️ 只在**最外层工作单元**上用：一个事务、或一条语句。事务**内部**的写不要调它（事务已经废了，
 * 内部重试无意义；嵌套还会放大次数），所以 `writeSessionEvents` 明确约定「并入调用方事务时不重试」。
 */

/** 同请求内的微退避：第 n 次失败后等 n×25ms。**不是**队列语义的指数退避 —— 那属于后台任务，不属于同步请求 */
export const WRITE_RETRY_BACKOFF_MS = 25;

/**
 * 通用可重试类：SQLite 单写者的撞锁（P2034 / P1008）与池排队超时（P2028 的 maxWait 变体）。
 * **不重试**事务体超时（P2028 expired）与永久错误（约束冲突、形状错、权限），重试只会白等。
 */
export function isRetryableWrite(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;

  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  const message =
    error instanceof Error
      ? error.message
      : 'message' in error && typeof error.message === 'string'
        ? error.message
        : '';

  // P1008：SQLite 的 busy_timeout 到点（连接器把它映射成 SocketTimeout，不是网络错误）
  if (code === 'P2034' || code === 'P1008') return true;
  // P2028 有两种：拿不到池连接可重试；事务体过期说明事务太大，重试没用
  if (code === 'P2028') return /Unable to start a transaction/i.test(message);

  return /database is locked|SQLITE_BUSY|write conflict/i.test(message);
}

export interface WriteRetryOptions {
  /** 总尝试次数（含第一次），缺省 2 */
  attempts?: number;
  /** 覆盖判据，缺省 `isRetryableWrite`：站点特有的可重试码（如事件写的抢 `seq`）在这里加 */
  isRetryable?: (error: unknown) => boolean;
}

/**
 * 按判据重试 `operation`；不可重试的**立即抛**，重试耗尽也抛（原样抛出最后一次的错误）。
 * 👇 `operation` 传进来的必须是**整个工作单元**（重建事务 / 重放单条语句），不是事务里的一步。
 */
export async function runWithWriteRetry<T>(
  label: string,
  operation: () => Promise<T>,
  options: WriteRetryOptions = {},
): Promise<T> {
  const attempts = options.attempts ?? 2;
  const isRetryable = options.isRetryable ?? isRetryableWrite;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isRetryable(error) || attempt === attempts) throw error;
      lastError = error;
      console.warn('[Write Retry]', { label, attempt, attempts, error });
      const { promise: elapsed, resolve: markElapsed } = Promise.withResolvers<void>();
      setTimeout(markElapsed, attempt * WRITE_RETRY_BACKOFF_MS);
      await elapsed;
    }
  }

  throw lastError ?? new Error(`${label} 重试耗尽`);
}
