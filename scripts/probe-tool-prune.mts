/**
 * 工具裁剪纯函数的冒烟探针（方案 14 §三 的可执行验收）。
 * 测：严格 1,000 / 288 / 幂等 / 码点安全 / 脚注合并 / 替换行不改身份 / 候选筛选。
 * 用法：`pnpm exec tsx scripts/probe-tool-prune.mts`（纯函数，不碰数据库）。
 */

import { COST_MODEL } from '@/agent/context/tokenEstimate';
import { foldSurfaceNodes, type SurfaceNode } from '@/agent/events/sessionProjection';
import {
  planToolResultPrunes,
  pruneToolResultText,
  TOOL_RESULT_PRUNE_MARKER,
} from '@/agent/events/toolResultPrune';
import {
  deriveCoordinates,
  type EventContentBlock,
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

/** 造一行 surface 事件（`append`）；坐标走生产同一条派生规则 */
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

/** 一条工具结果行：正文可指定长度与脚注 */
function toolResult(text: string, footnote?: string, isError = false): SessionEvent {
  const block: EventContentBlock = {
    type: 'tool-result',
    toolCallId: 'call_1',
    content: [{ type: 'text', text }],
    ...(footnote ? { footnote } : {}),
    ...(isError ? { isError: true } : {}),
  };
  return event('tool/result', {
    turn: 3,
    step: 2,
    message: { id: 'msg-tool-1', role: 'user', content: [block], source: { kind: 'tool', callId: 'call_1' } },
  });
}

const HEAD = 700;
const TAIL_BUDGET = 300;
const MARKER_CHARS = Array.from(TOOL_RESULT_PRUNE_MARKER).length;

console.log('── 长度与切片 ──');
const long = 'a'.repeat(3_820);
const pruned = pruneToolResultText(long, { headChars: HEAD, tailBudgetChars: TAIL_BUDGET, costModel: COST_MODEL });
ok('超过目标才裁', pruned !== null);
check('正文总长严格 = head + tailBudget', Array.from(pruned?.text ?? '').length, 1_000);
check('实际尾部 = 300 − 标记长度', pruned?.tailChars, TAIL_BUDGET - MARKER_CHARS);
check('原文长度如实记录', pruned?.originalLength, 3_820);
ok('原文 token 估算 > 0', (pruned?.originalTokens ?? 0) > 0);
ok('中间确实换成了标记', pruned?.text.includes(TOOL_RESULT_PRUNE_MARKER) === true);

check(
  '恰好等于目标 ⇒ 不裁',
  pruneToolResultText('b'.repeat(1_000), { headChars: HEAD, tailBudgetChars: TAIL_BUDGET, costModel: COST_MODEL }),
  null,
);
check(
  '裁过的正文再裁一次 ⇒ 不裁（幂等）',
  pruneToolResultText(pruned?.text ?? '', { headChars: HEAD, tailBudgetChars: TAIL_BUDGET, costModel: COST_MODEL }),
  null,
);

console.log('\n── 码点安全 ──');
const emoji = '😀'.repeat(1_200) + 'x';
const emojiPruned = pruneToolResultText(emoji, { headChars: HEAD, tailBudgetChars: TAIL_BUDGET, costModel: COST_MODEL });
check('按码点计数（emoji 不拆代理对）', Array.from(emojiPruned?.text ?? '').length, 1_000);
ok('结果里没有孤立代理（往返编码稳定）', emojiPruned?.text.isWellFormed() === true);

console.log('\n── 配置边界 ──');
try {
  pruneToolResultText(long, { headChars: HEAD, tailBudgetChars: MARKER_CHARS, costModel: COST_MODEL });
  ok('尾部预算 ≤ 标记长度时抛错', false);
} catch {
  ok('尾部预算 ≤ 标记长度时抛错', true);
}

console.log('\n── 替换消息（身份不变）──');
const withFootnote = planToolResultPrunes({
  events: [toolResult(long, '（原脚注：该小节被截断）', true)],
  headChars: HEAD,
  tailBudgetChars: TAIL_BUDGET,
  costModel: COST_MODEL,
});
const plannedMessage = withFootnote[0]?.message;
const plannedBlock = plannedMessage?.content.find((block) => block.type === 'tool-result');
check('命中一条', withFootnote.length, 1);
check('`message.id` 沿用原行', plannedMessage?.id, 'msg-tool-1');
check('`toolCallId` 不变', plannedBlock?.type === 'tool-result' ? plannedBlock.toolCallId : null, 'call_1');
check('`isError` 保留', plannedBlock?.type === 'tool-result' ? plannedBlock.isError : undefined, true);
check('原文来源保留', plannedMessage?.source, { kind: 'tool', callId: 'call_1' });
check(
  '脚注 = 原脚注 + 压缩说明（说明在围栏之外，是字面量）',
  plannedBlock?.type === 'tool-result' ? plannedBlock.footnote : null,
  `（原脚注：该小节被截断）\n（压缩：该结果原有 3820 字符，现保留前 700 与后 ${TAIL_BUDGET - MARKER_CHARS}）`,
);
check(
  '正文换成裁剪结果',
  plannedBlock?.type === 'tool-result' ? Array.from(plannedBlock.content[0].text).length : null,
  1_000,
);

console.log('\n── 候选筛选 ──');
const longRow = toolResult(long);
const shortRow = toolResult('c'.repeat(500));
const session = [
  event('turn/start', { turn: 3 }),
  event('user/message', {
    turn: 3,
    step: 2,
    message: { id: 'msg-user-1', role: 'user', content: [{ type: 'text', text: '问题' }], source: { kind: 'user' } },
  }),
  longRow,
  shortRow,
  event('turn/end', { turn: 3, reason: 'completed' }),
];
const picked = planToolResultPrunes({ events: session, headChars: HEAD, tailBudgetChars: TAIL_BUDGET, costModel: COST_MODEL });
check('只挑超长的 tool/result', picked.map((item) => item.original.seq), [longRow.seq]);
check('≤ 目标的工具结果不裁', picked.every((item) => item.original.seq !== shortRow.seq), true);
check(
  'active surface 只含三条消息（轮边界行不产消息）',
  foldSurfaceNodes(session).map((node: SurfaceNode) => node.event.type),
  ['user/message', 'tool/result', 'tool/result'],
);

console.log(`\n${failures === 0 ? '✅ 全部通过' : `❌ ${failures} 项失败`}`);
process.exit(failures === 0 ? 0 : 1);
