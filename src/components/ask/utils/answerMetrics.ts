import type { AgentStepEvent } from '@/agent/events/steps';
import type { StreamUsageAtom } from '@/agent/prompt/prompt';

/**
 * 一轮回答的度量（回答气泡底部那一行）：**最终回复正文**的 token + 真实墙钟
 *
 * ⚠️ 时间不能取 `atom.latencyMs` —— 那个字段是**首字延迟**（见 `StreamUsageAtom` 的注释），
 * 拿它当耗时会写出「1,265 token 只花 0.6 秒」这种不可能的账。这里按步的真实起止算。
 */
export interface AnswerMetrics {
  /** 最终那次模型调用的**正文** token：该步 `outputTokens − reasoningTokens` */
  bodyTokens: number;
  /** 本轮墙钟（第一步开始 → 最后一步结束）；轨迹缺失或有步没闭合时为 null */
  elapsedMs: number | null;
  /** 上游没回权威 usage，token 是本地估算值 */
  estimated: boolean;
  /** 悬浮说明：正文 / 该步思考 / 本轮合计 / 输入 / 缓存命中 / 首字延迟 */
  title: string;
}

/**
 * 轨迹的真实跨度：最早开始 → 最晚结束
 *
 * 有任何一步还在跑（缺 `finishedAt`）就返回 null —— 半程的数比不给更容易被误读。
 */
export function measureStepsSpanMs(steps: readonly AgentStepEvent[] | undefined): number | null {
  if (!steps || steps.length === 0) return null;

  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const step of steps) {
    if (!step.finishedAt) return null;
    const stepStart = new Date(step.startedAt).getTime();
    const stepEnd = new Date(step.finishedAt).getTime();
    if (!Number.isFinite(stepStart) || !Number.isFinite(stepEnd)) return null;
    start = Math.min(start, stepStart);
    end = Math.max(end, stepEnd);
  }
  return end >= start ? end - start : null;
}

/** 一秒以内报毫秒、超过报秒：本地工具多是毫秒级，写「0.0 秒」会像没跑 */
export function formatElapsed(elapsedMs: number): string {
  return elapsedMs < 1000 ? `${elapsedMs} 毫秒` : `${(elapsedMs / 1000).toFixed(1)} 秒`;
}

/**
 * 最终回复正文所在的那一步：**最后一个产出 text 块**的模型步
 *
 * 最后一步若只调了工具（或中断在半途），正文其实还在上一个步里 —— 退回它，别把 0 当成答案。
 */
function findFinalAnswerStep(steps: readonly AgentStepEvent[] | undefined): AgentStepEvent | null {
  if (!steps) return null;

  let picked: AgentStepEvent | null = null;
  for (const step of steps) {
    if (step.kind !== 'model') continue;
    const hasText = (step.contentBlocks ?? []).some((block) => block.type === 'text');
    if (!hasText) continue;
    if (!picked || step.stepIndex >= picked.stepIndex) picked = step;
  }
  return picked;
}

/**
 * 从助手消息的用量与轨迹算出底部那一行
 *
 * 口径：只算**最终那次模型调用**的正文（该步输出减去思考），不累加前面几步、不含工具调用参数。
 * 拿不到该步用量（旧日志 / 失败步 / 没有正文）时返回 null —— 不显示空壳。
 */
export function buildAnswerMetrics(params: {
  atom?: StreamUsageAtom;
  steps?: readonly AgentStepEvent[];
}): AnswerMetrics | null {
  const { atom, steps } = params;
  const finalStep = findFinalAnswerStep(steps);
  if (!finalStep || typeof finalStep.outputTokens !== 'number') return null;

  const stepReasoningTokens = finalStep.reasoningTokens ?? 0;
  const bodyTokens = finalStep.outputTokens - stepReasoningTokens;
  if (bodyTokens <= 0) return null;

  const estimated = atom?.estimated === true;
  const details: string[] = [`最终回复正文 ${bodyTokens.toLocaleString()} token`];
  if (stepReasoningTokens > 0) {
    details.push(`该步思考 ${stepReasoningTokens.toLocaleString()} token`);
  }
  if (typeof atom?.outputTokens === 'number') {
    details.push(`本轮产出合计 ${atom.outputTokens.toLocaleString()} token`);
  }
  if (typeof atom?.inputTokens === 'number') {
    const cached = atom.cachedTokens
      ? `（缓存命中 ${atom.cachedTokens.toLocaleString()}）`
      : '';
    details.push(`输入 ${atom.inputTokens.toLocaleString()}${cached}`);
  }
  if (typeof atom?.latencyMs === 'number') {
    details.push(`首字延迟 ${formatElapsed(atom.latencyMs)}`);
  }

  return {
    bodyTokens,
    elapsedMs: measureStepsSpanMs(steps),
    estimated,
    title: `${estimated ? '估算值。' : ''}${details.join('；')}。完整账目见「费用明细」`,
  };
}
