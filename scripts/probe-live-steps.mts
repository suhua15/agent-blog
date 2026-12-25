/**
 * live 轨迹合并的探针（零 IO）：帧 → `AgentStepEvent[]` 的形状与渲染复用
 *
 * 用法：`pnpm exec tsx scripts/probe-live-steps.mts`
 */

import { appendLiveDelta, settleRunningSteps, upsertLiveStep } from '@/components/ask/conversation/liveSteps';
import { buildAssistantSegments } from '@/agent/events/assistantSegments';
import type { TurnStepSnapshot } from '@/agent/stream/frames';
import type { AgentStepEvent } from '@/agent/events/steps';

const problems: string[] = [];
function check(condition: boolean, label: string): void {
  console.log(`  ${condition ? '✅' : '❌'} ${label}`);
  if (!condition) problems.push(label);
}

const modelStep = (overrides: Partial<TurnStepSnapshot> & { stepIndex: number }): TurnStepSnapshot => ({
  id: `step-row-${overrides.stepIndex}`,
  orderInStep: 0,
  kind: 'model',
  status: 'running',
  startedAt: '2026-10-17T00:00:00.000Z',
  ...overrides,
});

const toolStep = (id: string, status: 'running' | 'ok'): TurnStepSnapshot => ({
  id,
  stepIndex: 1,
  orderInStep: 1,
  parentStepId: 'step-row-1',
  kind: 'tool',
  status,
  toolName: 'read_current_article_section',
  toolArguments: '{"heading":"x"}',
  startedAt: '2026-10-17T00:00:01.000Z',
  ...(status === 'ok'
    ? { toolResult: '载荷', latencyMs: 12, finishedAt: '2026-10-17T00:00:02.000Z' }
    : {}),
});

const blocksOf = (steps: readonly AgentStepEvent[]) =>
  steps.map((step) => `${step.kind}:${step.contentBlocks.map((block) => `${block.type}:${block.text}`).join('|')}`);

// ───── ① delta 先到（占位格）→ 帧到了合并同一格 ─────
console.log('\n① delta 先到、step 帧后到');
{
  let steps = appendLiveDelta([], { stepIndex: 1, channel: 'reasoning', text: '先想' });
  check(steps.length === 1 && steps[0]!.id === 'live-step-1', `占位格按步号立起来（实际 ${steps[0]?.id}）`);

  steps = upsertLiveStep(steps, modelStep({ stepIndex: 1 }));
  check(steps.length === 1, `同一格合并、没有长出第二条（实际 ${steps.length} 条）`);
  check(steps[0]!.id === 'step-row-1', `真 id 覆盖占位 id（实际 ${steps[0]!.id}）`);
  check(blocksOf(steps).join() === 'model:reasoning:先想', `已累积的块没被帧冲掉（实际 ${blocksOf(steps).join()}）`);
}

// ───── ② 思考与正文交错：块按到达次序、同类相邻合并 ─────
console.log('\n② 思考 / 正文交错');
{
  let steps = upsertLiveStep([], modelStep({ stepIndex: 1 }));
  steps = appendLiveDelta(steps, { stepIndex: 1, channel: 'reasoning', text: '想' });
  steps = appendLiveDelta(steps, { stepIndex: 1, channel: 'reasoning', text: '完了' });
  steps = appendLiveDelta(steps, { stepIndex: 1, channel: 'text', text: '答' });
  steps = appendLiveDelta(steps, { stepIndex: 1, channel: 'reasoning', text: '再想' });
  check(
    blocksOf(steps).join() === 'model:reasoning:想完了|text:答|reasoning:再想',
    `块按到达次序、同类相邻合并（实际 ${blocksOf(steps).join()}）`,
  );
}

// ───── ③ 工具步：running → ok 按 id 合并成一条 ─────
console.log('\n③ 工具步 running → ok');
{
  let steps = [modelStep({ stepIndex: 1 }) as unknown as AgentStepEvent];
  steps = upsertLiveStep(steps, modelStep({ stepIndex: 1 }));
  steps = upsertLiveStep(steps, toolStep('tool-row-1', 'running'));
  steps = upsertLiveStep(steps, toolStep('tool-row-1', 'ok'));
  const tools = steps.filter((step) => step.kind === 'tool');
  check(tools.length === 1, `同一工具步只有一条（实际 ${tools.length} 条）`);
  check(
    tools[0]!.status === 'ok' && tools[0]!.toolResult === '载荷' && tools[0]!.latencyMs === 12,
    `终态与结果合并进来（实际 ${tools[0]?.status} / ${tools[0]?.toolResult} / ${tools[0]?.latencyMs}）`,
  );
}

// ───── ④ 收尾：还挂 running 的步统一收口 ─────
console.log('\n④ 收口 running 步');
{
  const settled = settleRunningSteps(
    [modelStep({ stepIndex: 1 }) as unknown as AgentStepEvent, toolStep('tool-row-1', 'running') as unknown as AgentStepEvent],
    'aborted',
    1_700_000_000_000,
  );
  check(
    settled.every((step) => step.status === 'aborted' && Boolean(step.finishedAt)),
    `两条都收成 aborted 并补了 finishedAt（实际 ${settled.map((step) => step.status).join(',')}）`,
  );
}

// ───── ⑤ 端到端：live 形状直接喂现有的分段装配（不需要第二套渲染） ─────
console.log('\n⑤ live 形状 ⇒ buildAssistantSegments');
{
  let steps: AgentStepEvent[] = [];
  steps = upsertLiveStep(steps, modelStep({ stepIndex: 1 }));
  steps = appendLiveDelta(steps, { stepIndex: 1, channel: 'text', text: '答一' });
  steps = upsertLiveStep(steps, modelStep({ stepIndex: 1, status: 'ok', finishedAt: '2026-10-17T00:00:01.000Z' }));
  steps = upsertLiveStep(steps, toolStep('tool-row-1', 'ok'));
  steps = upsertLiveStep(steps, modelStep({ stepIndex: 2, id: 'step-row-2' }));
  steps = appendLiveDelta(steps, { stepIndex: 2, channel: 'text', text: '答二' });

  const segments = buildAssistantSegments('答一\n\n答二', steps);
  check(
    segments.map((segment) => segment.kind).join(',') === 'text,tool,text',
    `分段按时序是「正文 → 工具块 → 正文」（实际 ${segments.map((segment) => segment.kind).join(',')}）`,
  );
  check(
    segments.filter((segment) => segment.kind === 'text').map((segment) => (segment.kind === 'text' ? segment.text : '')).join('|') ===
      '答一|答二',
    '两段正文没有重复也没有丢',
  );
}

console.log(
  problems.length === 0
    ? '\n✅ 探针全过：live 帧合并的形状与渲染复用符合预期'
    : `\n❌ ${problems.length} 项失败：\n   - ${problems.join('\n   - ')}`,
);
process.exit(problems.length === 0 ? 0 : 1);
