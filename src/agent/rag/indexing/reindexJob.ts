export type ReindexJobPhase =
  | 'idle'
  | 'reindexing'
  | 'embedding'
  /** 文章索引跑完，但 embedding runtime 不可用（未启用 / 无 Key / Key 解不开）→ 补向量整段跳过 */
  | 'embedding-skipped'
  | 'done'
  | 'failed';

export interface ReindexJobState {
  phase: ReindexJobPhase;
  totalArticles: number;
  processedArticles: number;
  totalChunks: number;
  processedChunks: number;
  embeddedChunks: number;
  failedChunks: number;
  startedAt: number | null;
  finishedAt: number | null;
}

interface ReindexJobGlobal {
  __ragReindexJob?: ReindexJobState;
}

const EMPTY_JOB: ReindexJobState = {
  phase: 'idle',
  totalArticles: 0,
  processedArticles: 0,
  totalChunks: 0,
  processedChunks: 0,
  embeddedChunks: 0,
  failedChunks: 0,
  startedAt: null,
  finishedAt: null,
};

function getJob(): ReindexJobState {
  const globalStore = globalThis as typeof globalThis & ReindexJobGlobal;
  if (globalStore.__ragReindexJob === undefined) {
    globalStore.__ragReindexJob = { ...EMPTY_JOB };
  }
  return globalStore.__ragReindexJob;
}

/** 读任务快照；GET 与 reindex POST 共用同一进程状态。 */
export function readReindexJob(): ReindexJobState {
  return { ...getJob() };
}

/** 开始任务；已有任务在跑时返回 false。 */
export function beginReindexJob(): boolean {
  const job = getJob();
  if (job.phase === 'reindexing' || job.phase === 'embedding') return false;
  Object.assign(job, EMPTY_JOB, {
    phase: 'reindexing',
    startedAt: Date.now(),
  });
  return true;
}

/** 更新任务进度；只覆盖传入字段。 */
export function updateReindexJob(patch: Partial<ReindexJobState>): void {
  Object.assign(getJob(), patch);
}

/** 结束任务；失败只保留阶段，不把上游原始错误写进响应。 */
export function finishReindexJob(phase: 'done' | 'failed' | 'embedding-skipped'): void {
  Object.assign(getJob(), { phase, finishedAt: Date.now() });
}
