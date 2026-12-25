/**
 * 摘要纯计算的探针：切范围（当前轮之前全部）、transcript 形状、输出预算边界。
 * 用法：`pnpm exec tsx scripts/probe-summary-compaction.mts`（不碰数据库、不发请求）。
 */

import { COST_MODEL } from '@/agent/context/tokenEstimate';
import {
  buildSummaryTranscript,
  planSummaryCompaction,
  planSummaryOutputBudget,
} from '@/agent/events/summaryCompaction';
import {
  deriveCoordinates,
  type EventMessage,
  type SessionEvent,
  type SessionEventData,
  type SessionEventType,
} from '@/agent/events/sessionEvents';

let failures = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  if (!same) failures += 1;
  console.log(`${same ? '✅' : '❌'} ${label}${same ? '' : `\n     got: ${JSON.stringify(actual)}\n     want: ${JSON.stringify(expected)}`}`);
}

function ok(label: string, condition: boolean): void {
  if (!condition) failures += 1;
  console.log(`${condition ? '✅' : '❌'} ${label}`);
}

let seq = 0;

function event<T extends SessionEventType>(type: T, data: SessionEventData<T>): SessionEvent {
  seq += 1;
  const coordinates = deriveCoordinates(data);
  return {
    id: `evt-${seq}`,
    seq,
    time: 1_700_000_000_000 + seq,
    type,
    data,
    surfaceOp: { op: 'append' },
    sourceEventSeqs: null,
    ignorable: false,
    turn: coordinates.turn,
    step: coordinates.step,
  } as SessionEvent;
}

const userMessage = (turn: number, step: number, text: string): SessionEvent =>
  event('user/message', {
    turn,
    step,
    message: { id: `msg-u-${turn}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } },
  });

const assistantMessage = (turn: number, step: number, text: string): SessionEvent =>
  event('assistant/message', {
    turn,
    step,
    message: {
      id: `msg-a-${turn}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      source: { kind: 'model', provider: 'probe', model: 'probe' },
    },
  });

const toolResult = (turn: number, step: number, text: string): SessionEvent =>
  event('tool/result', {
    turn,
    step,
    message: {
      id: `msg-t-${turn}`,
      role: 'user',
      content: [{ type: 'tool-result', toolCallId: `call-${turn}`, content: [{ type: 'text', text }] }],
      source: { kind: 'tool', callId: `call-${turn}` },
    },
  });

const turnStart = (turn: number): SessionEvent => event('turn/start', { turn });

const systemRow = (): SessionEvent =>
  event('system/message', {
    turn: 1,
    step: 0,
    message: {
      id: 'msg-system',
      role: 'system',
      content: [{ type: 'text', text: '系统提示词不该进摘要' }],
      source: { kind: 'plugin', plugin: 'ask-system-prompt' },
    },
  });

/** 上一条检查点：surface `replace`，锚在它遮蔽的第一行上（seq 更大，但位置更早） */
const previousCheckpoint = (sourceSeqs: number[], anchorSeq: number, text: string): SessionEvent => {
  const message: EventMessage = {
    id: 'msg-summary-prev',
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'plugin', plugin: 'compaction' },
  };
  const row = event('user/message', { turn: 1, step: 0, message });
  return {
    ...row,
    surfaceOp: { op: 'replace', startSeq: anchorSeq, endSeq: sourceSeqs[sourceSeqs.length - 1] ?? anchorSeq },
    sourceEventSeqs: sourceSeqs,
  };
};

console.log('── 范围：当前轮之前全部，system 与当前轮排除 ──');
const system = systemRow();
const turn1 = [userMessage(1, 0, '第一问'), assistantMessage(1, 1, '第一答')];
const turn2 = [userMessage(2, 0, '第二问'), assistantMessage(2, 1, '第二答')];
const turn3 = [userMessage(3, 0, '第三问'), toolResult(3, 1, '第三轮读到的正文')];
const turn4 = [userMessage(4, 0, '当前问')];
const log = [system, turnStart(1), ...turn1, turnStart(2), ...turn2, turnStart(3), ...turn3, turnStart(4), ...turn4];

const plan = planSummaryCompaction({ events: log, currentTurn: 4, costModel: COST_MODEL });
ok('有可切内容', plan !== null);
check('候选项 = 第 1–3 轮的全部 active 行（不含 system）', plan?.nodes.map((node) => node.event.type), [
  'user/message',
  'assistant/message',
  'user/message',
  'assistant/message',
  'user/message',
  'tool/result',
]);
check('被遮蔽集合 = 那 6 行', plan?.sourceEventSeqs, plan?.nodes.map((node) => node.event.seq));
check('起始锚点 = 范围内最早节点', plan?.startSeq, turn1[0].seq);
check('末尾 = 范围内最后节点', plan?.endSeq, turn3[1].seq);
check('轮数 / 行数', [plan?.summarizedTurns, plan?.summarizedMessages], [3, 6]);
ok('system/message 不在集合里', plan?.sourceEventSeqs.includes(system.seq) === false);
ok('当前轮不在集合里', plan?.sourceEventSeqs.includes(turn4[0].seq) === false);

check(
  '只有当前轮 ⇒ 无可切内容',
  planSummaryCompaction({ events: [system, turnStart(4), ...turn4], currentTurn: 4, costModel: COST_MODEL }),
  null,
);

console.log('\n── 上一条检查点：被吞掉、不计入轮数、startSeq > endSeq ──');
const checkpoint = previousCheckpoint([turn1[0].seq, turn1[1].seq], turn1[0].seq, '第 1 轮已压缩');
const logWithCheckpoint = [system, turnStart(1), turnStart(2), turnStart(3), ...turn1, ...turn2, ...turn3, checkpoint, turnStart(4), ...turn4];
const plan2 = planSummaryCompaction({ events: logWithCheckpoint, currentTurn: 4, costModel: COST_MODEL });
check('检查点在范围内且排在最早位置', plan2?.nodes[0].event.seq, checkpoint.seq);
ok('startSeq 比 endSeq 大', (plan2?.startSeq ?? 0) > (plan2?.endSeq ?? 0));
check('检查点不计入 summarizedTurns', plan2?.summarizedTurns, 3);

console.log('\n── transcript 形状 ──');
const transcript = buildSummaryTranscript(plan2?.nodes ?? []);
ok('角色标记在（用户 / 助手 / 工具结果）', ['【用户】', '【助手】', '【工具结果】'].every((marker) => transcript.includes(marker)));
ok('上一条检查点用 <compacted-summary> 包住', transcript.includes('<compacted-summary>\n第 1 轮已压缩\n</compacted-summary>'));
ok('system 文本不出现', !transcript.includes('系统提示词不该进摘要'));
ok('当前轮不出现', !transcript.includes('当前问'));

console.log('\n── transcript 补充：文章标题与上次失败 ──');
const failedEnd = { ...event('compaction/end', { turn: 2, step: null, shadowedCount: 2, errorCode: 'empty_summary' }) };
const okEnd = { ...event('compaction/end', { turn: 3, step: null, shadowedCount: 0, errorCode: null }) };
const plan3 = planSummaryCompaction({
  events: [...logWithCheckpoint, failedEnd, okEnd],
  currentTurn: 4,
  costModel: COST_MODEL,
});
check('只记最近一次失败（成功的那条不算）', plan3?.lastFailure, { turn: 2, errorCode: 'empty_summary' });
const transcript3 = buildSummaryTranscript(plan3?.nodes ?? [], {
  articleTitle: 'Float32浮点数字节存储形式',
  lastCompactionFailure: plan3?.lastFailure,
});
ok('标题打头', transcript3.startsWith('【当前文章】Float32浮点数字节存储形式'));
ok('失败记录收尾', transcript3.endsWith('【此前的压缩记录】\n- 第 2 轮压缩失败：empty_summary'));
ok('不给标题就不出现该段', !buildSummaryTranscript(plan3?.nodes ?? []).includes('【当前文章】'));

console.log('\n── 输出预算 ──');
check(
  '剩余充足 ⇒ 正文额度 + 思考预算',
  planSummaryOutputBudget({ remainingTokens: 100_000, estimatedInputTokens: 1_000, summaryMaxTokens: 2_048 }),
  { ok: true, maxOutputTokens: 2_048 + 4_096 },
);
check(
  '剩余不够「思考 + 正文额度」⇒ 按剩余收窄，正文仍够写',
  planSummaryOutputBudget({ remainingTokens: 6_000, estimatedInputTokens: 1_000, summaryMaxTokens: 2_048 }),
  { ok: true, maxOutputTokens: 5_000 },
);
check(
  '扣掉思考预算后正文不足 128 ⇒ 跳过（只吐思考的调用不值得发）',
  planSummaryOutputBudget({ remainingTokens: 5_000, estimatedInputTokens: 850, summaryMaxTokens: 2_048 }),
  { ok: false, reason: 'quota' },
);
check('输入超过剩余 ⇒ 跳过', planSummaryOutputBudget({ remainingTokens: 500, estimatedInputTokens: 900, summaryMaxTokens: 2_048 }), {
  ok: false,
  reason: 'quota',
});

console.log(`\n${failures === 0 ? '✅ 全部通过' : `❌ ${failures} 项失败`}`);
process.exit(failures === 0 ? 0 : 1);
