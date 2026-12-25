/**
 * live 轨迹的**合并规则**（纯函数）：`step` / `tool` / `delta` 帧 → `AgentStepEvent[]`
 *
 * 形状与投影逐字段一致 ⇒ `AskMessageItemView` 不需要第二套渲染；内容块复用服务端的
 * `appendModelOutputDelta`（同一份合并规则）。`userMessageId` 留空：live 不按提问分桶。
 */

import { appendModelOutputDelta } from '@/agent/loop/modelOutput';
import type { AgentStepEvent, AgentStepStatus } from '@/agent/events/steps';
import type { TurnStepSnapshot } from '@/agent/stream/frames';

/** delta 先到、`step` 帧还没到时用的占位 id（真 id 到来后按 `kind + stepIndex` 合并进同一格） */
const liveStepId = (stepIndex: number): string => `live-step-${stepIndex}`;

function findModelStepIndex(steps: readonly AgentStepEvent[], stepIndex: number): number {
  return steps.findIndex((step) => step.kind === 'model' && step.stepIndex === stepIndex);
}

/** 合并一帧步快照（模型步按步号、工具步按 id）：返回新数组，旧数组不动 */
export function upsertLiveStep(
  steps: readonly AgentStepEvent[],
  snapshot: TurnStepSnapshot,
): AgentStepEvent[] {
  const next = [...steps];
  const index =
    snapshot.kind === 'model' ? findModelStepIndex(next, snapshot.stepIndex) : next.findIndex((step) => step.id === snapshot.id);
  const current = index >= 0 ? next[index]! : null;

  const merged: AgentStepEvent = {
    ...(current ?? {
      id: snapshot.id,
      userMessageId: '',
      stepIndex: snapshot.stepIndex,
      orderInStep: snapshot.orderInStep,
      kind: snapshot.kind,
      status: snapshot.status,
      contentBlocks: [],
      startedAt: snapshot.startedAt,
    }),
    ...snapshot,
    // 内容块不在帧里：始终保留客户端已累积的那份
    contentBlocks: current?.contentBlocks ?? [],
  };

  if (index >= 0) next[index] = merged;
  else next.push(merged);
  return next;
}

/** 追加一片增量（正文或思考）：找不到对应模型步时先立一格占位，帧到了再合并 */
export function appendLiveDelta(
  steps: readonly AgentStepEvent[],
  params: { stepIndex: number; channel: 'text' | 'reasoning'; text: string },
): AgentStepEvent[] {
  const next = [...steps];
  let index = findModelStepIndex(next, params.stepIndex);
  if (index < 0) {
    next.push({
      id: liveStepId(params.stepIndex),
      userMessageId: '',
      stepIndex: params.stepIndex,
      orderInStep: 0,
      kind: 'model',
      status: 'running',
      contentBlocks: [],
      startedAt: new Date().toISOString(),
    });
    index = next.length - 1;
  }

  const step = next[index]!;
  const blocks = step.contentBlocks.map((block) => ({ ...block }));
  appendModelOutputDelta(blocks, params.channel, params.text);
  next[index] = { ...step, contentBlocks: blocks };
  return next;
}

/**
 * 把还挂着 `running` 的步收口
 *
 * 失败 / 中断的收尾帧不会逐条下来（`step_finished` 未必发得出去）—— 由客户端在
 * `done` / `error` / abort 时统一收口，否则轨迹里会永远留一个「执行中」。
 */
export function settleRunningSteps(
  steps: readonly AgentStepEvent[],
  status: Exclude<AgentStepStatus, 'running'>,
  at: number,
): AgentStepEvent[] {
  return steps.map((step) =>
    step.status === 'running' ? { ...step, status, finishedAt: new Date(at).toISOString() } : step,
  );
}
