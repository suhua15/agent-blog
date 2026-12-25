import type { EmbeddingRequestError } from '@/agent/rag/embedding/dashscopeClient';

const KEY_INVALID_COOLDOWN_MS = 5 * 60 * 1000;
const RATE_LIMIT_COOLDOWN_MS = 30 * 1000;

export type EmbeddingCooldownReason = 'key_invalid' | 'rate_limited';

interface ProviderHealthState {
  blockedUntil: number;
  reason: EmbeddingCooldownReason | null;
}

type ProviderHealthGlobal = typeof globalThis & {
  __ragEmbeddingHealth?: ProviderHealthState;
};

// 单进程共享；同一 Key 连续失败时不必每个请求都再打一次上游
const state = ((globalThis as ProviderHealthGlobal).__ragEmbeddingHealth ??= {
  blockedUntil: 0,
  reason: null,
});

export interface EmbeddingProviderHealth {
  reason: EmbeddingCooldownReason | null;
  blockedUntil: number;
}

/** 后台展示用快照；已到期的冷却在这里顺手清掉。 */
export function readEmbeddingProviderHealth(now: number = Date.now()): EmbeddingProviderHealth {
  if (state.blockedUntil <= now) {
    state.blockedUntil = 0;
    state.reason = null;
  }
  return { reason: state.reason, blockedUntil: state.blockedUntil };
}

/** 返回到期前的冷却原因；无冷却或已到期返回 null。 */
export function getEmbeddingProviderBlockReason(
  now: number = Date.now(),
): EmbeddingCooldownReason | null {
  return readEmbeddingProviderHealth(now).reason;
}

/** 401/403 冷却 5 分钟，429 冷却 30 秒；其他错误不冷却。 */
export function recordEmbeddingProviderFailure(error: EmbeddingRequestError): void {
  const cooldownMs =
    error.code === 'key_invalid'
      ? KEY_INVALID_COOLDOWN_MS
      : error.code === 'rate_limited'
        ? RATE_LIMIT_COOLDOWN_MS
        : 0;
  if (cooldownMs === 0) return;

  const blockedUntil = Date.now() + cooldownMs;
  if (blockedUntil <= state.blockedUntil) return;
  state.blockedUntil = blockedUntil;
  state.reason = error.code === 'key_invalid' ? 'key_invalid' : 'rate_limited';
}

/** 查询成功后清掉冷却，避免恢复后仍被旧状态挡住。 */
export function clearEmbeddingProviderHealth(): void {
  state.blockedUntil = 0;
  state.reason = null;
}
