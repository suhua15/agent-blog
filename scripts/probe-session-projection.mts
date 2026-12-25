/**
 * 投影的**冒烟探针**（P1 的回归网之一）
 *
 * 用法：`pnpm exec tsx scripts/probe-session-projection.mts`
 *
 * 【它测什么】`projectSession()` 是纯函数，所以这里**不碰数据库、不起服务**：直接喂一份
 * 覆盖 16 类 dsh 事件 + `app/notice` 的合成行集，断言四个读模型（07 §6）都长对了 ——
 * 以及**降级路径**（工具链不平衡时只留提问与最终回答）。
 *
 * 【为什么合成而不读库】读库版本要等写入侧切换完成（那时行是真事件）；在这之前，
 * 合成行集是唯一能把投影与「写入侧还没写」解耦的测法。切换完成后本脚本应改成
 * 「读真会话 → 投影 → 断言」，见 07 §7.1 的验收。
 */

import { buildAssistantSegments } from '@/agent/events/assistantSegments';
import { composeTurnUserMessage, TURN_CONTEXT_PLUGIN } from '@/agent/prompt/prompt';
import { wrapTurnContextPayload } from '@/agent/prompt/turnContextEnvelope';
import { wrapToolResultPayload } from '@/agent/prompt/toolResultEnvelope';
import { projectSession, foldSurface, findUnbalancedToolCall, toLoopMessages } from '@/agent/events/sessionProjection';
import { projectionToMessageItems } from '@/components/ask/utils/sessionTimeline';
import { estimateContextUsage } from '@/agent/context/contextUsage';
import {
  buildAssistantMessageEvent,
  buildToolResultEvent,
  buildUserMessageEvent,
} from '@/agent/events/sessionEventBuilders';
import {
  deriveCoordinates,
  parseSessionEventRow,
  type EventMessage,
  type SessionEventData,
  type SessionEventInput,
  type SessionEvent,
  type SessionEventType,
} from '@/agent/events/sessionEvents';
import { assertSurfaceOp, type SurfaceOp } from '@/agent/events/surfaceOpColumn';

let failures = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const same = canonical(actual) === canonical(expected);
  if (!same) failures += 1;
  console.log(`${same ? '✅' : '❌'} ${label}${same ? '' : `\n     got: ${JSON.stringify(actual)}\n     want: ${JSON.stringify(expected)}`}`);
}

/** 键序无关的规范化（对象比较只看「有哪些键、值是什么」） */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
    }
    return item;
  });
}

function ok(label: string, condition: boolean): void {
  if (!condition) failures += 1;
  console.log(`${condition ? '✅' : '❌'} ${label}`);
}

let seq = 0;

/** 造一行事件（`isSurface = true` 的行自动带 `{op:'append'}`） */
function event<T extends SessionEventType>(
  type: T,
  data: SessionEventData<T>,
  options: { surface?: boolean } = {},
): SessionEvent {
  seq += 1;
  const isSurface = options.surface === true;
  return {
    id: `evt-${seq}`,
    seq,
    time: 1_700_000_000_000 + seq * 1000,
    type,
    data,
    surfaceOp: isSurface ? { op: 'append' } : null,
    sourceEventSeqs: null,
    ignorable: false,
    turn: deriveCoordinates(data).turn,
    step: deriveCoordinates(data).step,
  } as SessionEvent;
}

const message = (role: 'system' | 'user' | 'assistant', text: string) => ({
  id: `msg-${seq}`,
  role,
  content: [{ type: 'text' as const, text }],
  source:
    role === 'user'
      ? ({ kind: 'user' } as const)
      : role === 'assistant'
        ? ({ kind: 'model', provider: 'deepseek-official', model: 'deepseek-v4-flash' } as const)
        : ({ kind: 'plugin', plugin: 'ask-system-prompt' } as const),
});

// ── 合成一轮完整对话：提问 → 模型步(带工具调用) → 工具步 → 模型步(收尾作答) ──
const events: SessionEvent[] = [
  event('turn/start', { turn: 1 }),
  event('step/start', { turn: 1, step: 1 }),
  event('system/message', { turn: 1, step: 0, message: message('system', '系统提示词') }, { surface: true }),
  event(
    'user/message',
    {
      turn: 1,
      step: 0,
      message: message('user', '这次讲了什么？'),
      selection: { quote: '划词', heading: '2.1 架构' },
    },
    { surface: true },
  ),
  event(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      message: {
        id: 'msg-assistant-1',
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '先读一节看看' },
          { type: 'text', text: '我去读一下这一节。' },
          { type: 'tool-call', id: 'call_1', name: 'read_article_section', arguments: '{"heading":"2.1"}' },
        ],
        source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      },
      usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, cacheReadTokens: 0, reasoningTokens: 5 },
    },
    { surface: true },
  ),
  event('tool/call', { turn: 1, step: 1, callId: 'call_1', name: 'read_article_section', arguments: '{"heading":"2.1"}' }),
  event(
    'tool/result',
    {
      turn: 1,
      step: 1,
      message: {
        id: 'msg-tool-1',
        role: 'user',
        content: [{ type: 'tool-result', toolCallId: 'call_1', content: [{ type: 'text', text: '这一节讲的是缓存一致性。' }], isError: false }],
        source: { kind: 'tool', callId: 'call_1' },
      },
    },
    { surface: true },
  ),
  // 关步在该步**最后**：它请求的工具已经结算（2026-09-27 起与 dsh 同形）
  event('step/end', { turn: 1, step: 1, status: 'ok', errorCode: null }),
  // 工具执行**不占步号**：下一次模型调用仍是第 2 步
  event('step/start', { turn: 1, step: 2 }),
  event(
    'assistant/message',
    {
      turn: 1,
      step: 2,
      // ⚠️ **交错**：正文 → 思考 → 正文。归档与渲染都必须保持这个次序（从前会被压成「思考在前」）
      message: {
        id: 'msg-assistant-2',
        role: 'assistant',
        content: [
          { type: 'text', text: '它讲的是' },
          { type: 'reasoning', text: '再确认一下' },
          { type: 'text', text: '缓存一致性。' },
        ],
        source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      },
      usage: { inputTokens: 200, outputTokens: 20, totalTokens: 220, cacheReadTokens: 180, reasoningTokens: 0 },
    },
    { surface: true },
  ),
  event('step/end', { turn: 1, step: 2, status: 'ok', errorCode: null }),
  event('turn/end', { turn: 1, reason: 'completed' }),
  event('model/selection', { provider: 'deepseek-official', model: 'deepseek-v4-flash', failoverFrom: null }),
  event('request/context', { provider: 'deepseek-official', model: 'deepseek-v4-flash', contextWindow: 128000 }),
  event('session/title', { title: '这次讲了什么', source: { kind: 'fallback' } }),
  event('app/notice', { text: '⚠️ 提示：免费额度已用完' }),
];

const projection = projectSession(events);

console.log('── 消息序列（装配用）──');
check('消息条数 = 4（system + 提问 + 两次 assistant + 工具结果 = 5，按块拆算见下）',
  projection.messages.map((item) => item.role), ['system', 'user', 'assistant', 'user', 'assistant']);
ok('工具结果在中立形态里是 user 角色消息（不是 tool）', projection.messages[3]?.source.kind === 'tool');
ok('配对校验通过（平衡）', findUnbalancedToolCall(projection.messages) === null);

console.log('\n── 轮（气泡 / 引用行 / 用量 / 列表）──');
const turn = projection.turns[0];
check('轮数', projection.turns.length, 1);
check('轮号', turn?.turn, 1);
check('提问', turn?.question, '这次讲了什么？');
check('回答 = 各模型步的可见文本拼接（**不含思考**）', turn?.answer, '我去读一下这一节。\n\n它讲的是缓存一致性。');
check('选区（只喂界面）', turn?.selection, { quote: '划词', heading: '2.1 架构' });
check('模型 / provider', [turn?.model, turn?.provider], ['deepseek-v4-flash', 'deepseek-official']);
check('结束原因', turn?.reason, 'completed');
check('本轮用量 = 各步相加', turn?.usage, { inputTokens: 300, outputTokens: 30, totalTokens: 330, cacheReadTokens: 180, reasoningTokens: 5 });

console.log('\n── 步（轨迹）──');
check('轨迹条数 = 2 次模型调用 + 1 个工具块', projection.steps.length, 3);
check('步 1 = 模型步', [projection.steps[0]?.kind, projection.steps[0]?.status], ['model', 'ok']);
check('步 1 内容块（保序：思考在前、正文在后）', projection.steps[0]?.contentBlocks, [
  { type: 'reasoning', text: '先读一节看看' },
  { type: 'text', text: '我去读一下这一节。' },
]);
// 耗时不再存在事件里：起止取两行 `time` 之差（合成行每行 +1s，步 1 的 start=+2000 / end=+8000）
check('步 1 耗时 = 两行 time 之差', projection.steps[0]?.latencyMs, 6000);
check('工具块（名 / 原始参数 / 结果载荷）',
  [projection.steps[1]?.kind, projection.steps[1]?.toolName, projection.steps[1]?.toolArguments, projection.steps[1]?.toolResult],
  ['tool', 'read_article_section', '{"heading":"2.1"}', '这一节讲的是缓存一致性。']);
check('工具块的状态与错误码', [projection.steps[1]?.status, projection.steps[1]?.errorCode], ['ok', null]);
check('工具块没有内容块（内容块是模型步的形状）', projection.steps[1]?.contentBlocks, []);
check('工具块与它的模型产出**同号**（工具执行不占步号）',
  [projection.steps[1]?.stepIndex, (projection.steps[1]?.orderInStep ?? 0) > 0], [1, true]);
check('步 3 = 收尾作答的模型步', [projection.steps[2]?.kind, projection.steps[2]?.stepIndex], ['model', 2]);
check('步 3 内容块保持**交错次序**（正文 → 思考 → 正文）', projection.steps[2]?.contentBlocks, [
  { type: 'text', text: '它讲的是' },
  { type: 'reasoning', text: '再确认一下' },
  { type: 'text', text: '缓存一致性。' },
]);
check('轨迹按 (步号, 步内序号) 升序', projection.steps.map((step) => step.stepIndex), [1, 1, 2]);
check('模型产出的步内序号恒为 0', [projection.steps[0]?.orderInStep, projection.steps[2]?.orderInStep], [0, 0]);

console.log('\n── 气泡分段（交错渲染）──');
check('分段按块次序交错：思考 → 文字 → 工具 → 文字 → 思考 → 文字',
  buildAssistantSegments(turn?.answer ?? '', projection.steps).map((segment) => segment.kind),
  ['thinking', 'text', 'tool', 'text', 'thinking', 'text']);
check('步的锚点 = 该轮提问的消息 ID（界面靠它挂到气泡）',
  [projection.steps[0]?.userMessageId, projection.steps[1]?.parentStepId === projection.steps[0]?.id,
    projection.steps[1]?.userMessageId],
  [projection.messages[1]?.id, true, projection.messages[1]?.id]);

console.log('\n── 提示行 / 标题 / 累计用量 ──');
check('提示行', projection.notices.map((notice) => notice.text), ['⚠️ 提示：免费额度已用完']);
check('标题', projection.title, '这次讲的是什么'.slice(0, 0) + '这次讲了什么');
check('累计用量', projection.usage, { inputTokens: 300, outputTokens: 30, cacheReadTokens: 180, reasoningTokens: 5, totalTokens: 330 });

console.log('\n── 降级：工具链不平衡（有 tool-call 无 tool/result）──');
const brokenEvents = events.filter((item) => item.type !== 'tool/result' && item.type !== 'tool/call');
const folded = foldSurface(brokenEvents);
ok('折叠后能查出不平衡', findUnbalancedToolCall(folded) !== null);
const degraded = projectSession(brokenEvents);
check('降级后只留「提问 + 最终回答」',
  degraded.messages.map((item) => item.role), ['system', 'user', 'assistant']);
ok('降级后配对重新平衡', findUnbalancedToolCall(degraded.messages) === null);

console.log('\n── 构造器 → 投影（写入侧与读取侧的契约）──');
const context = { turn: 7, step: 1, time: 1_800_000_000_000 };

/** 模拟服务端：填派生列 + 分配 seq（写入方不得自己填这两列） */
function toServerRow(input: SessionEventInput): SessionEvent {
  const coordinates = deriveCoordinates(input.data);
  seq += 1;
  return {
    id: input.id,
    seq,
    time: input.time,
    type: input.type,
    data: input.data,
    surfaceOp: input.surfaceOp ?? null,
    sourceEventSeqs: input.sourceEventSeqs ?? null,
    ignorable: input.ignorable === true,
    turn: coordinates.turn,
    step: coordinates.step,
  } as SessionEvent;
}

const built: SessionEvent[] = [
  toServerRow(buildUserMessageEvent({
    message: { role: 'user', content: '第 7 轮的问题' },
    context,
    messageId: 'anchor-7',
    selection: { quote: '引文', heading: '小节' },
  })),
  toServerRow(buildAssistantMessageEvent({
    message: {
      role: 'assistant',
      content: '先读一节',
      toolCalls: [{
        id: 'call_9',
        name: 'read_article_section',
        rawArguments: '{"heading":"1"}',
        arguments: { heading: '1' },
        parseError: null,
      }],
    },
    context,
    // 内容块按到达次序：思考先到、正文后到（与真实一轮同形）
    contentBlocks: [
      { type: 'reasoning', text: '想一下要读哪节' },
      { type: 'text', text: '先读一节' },
    ],
    provider: 'own_key',
    model: 'deepseek-v4-flash',
    usage: { inputTokens: 50, outputTokens: 5, totalTokens: 55, cacheReadTokens: 0 },
  })),
  toServerRow(buildToolResultEvent({
    message: { role: 'tool', toolCallId: 'call_9', name: 'read_article_section', content: '这一节的正文' },
    context: { turn: 7, step: 2, time: context.time + 1 },
    isError: false,
  })),
];

const builtProjection = projectSession(built);
check('中立消息角色序列（工具结果是 user 角色）',
  builtProjection.messages.map((item) => item.role), ['user', 'assistant', 'user']);
check('工具调用往返（`arguments` 保留原始串）',
  builtProjection.messages[1]?.content.find((block) => block.type === 'tool-call'),
  { type: 'tool-call', id: 'call_9', name: 'read_article_section', arguments: '{"heading":"1"}' });
check('工具结果块往返（`isError: false` 按「缺省即省略」不出现）', builtProjection.messages[2]?.content[0],
  { type: 'tool-result', toolCallId: 'call_9', content: [{ type: 'text', text: '这一节的正文' }] });
check('直译回循环消息（装配真正吃的那一份）', toLoopMessages(builtProjection.messages, 'probe-seed'), [
  { role: 'user', content: '第 7 轮的问题' },
  { role: 'assistant', content: '先读一节', toolCalls: [{ id: 'call_9', name: 'read_article_section', arguments: { heading: '1' }, rawArguments: '{"heading":"1"}', parseError: null }] },
  // ⚠️ 工具名必须**原样带回来**：它只在发起调用的那条 assistant 消息里（`tool-call` 块），
  //    工具结果在后来那条 user 消息 —— 这两条隔着一轮，漏查就会让下一轮装配出的字节
  //    与当初发出去的字节不一致（前缀缓存从工具消息处断开）。2026-09-21 修（此前这里是 `name: ''`）
  {
    role: 'tool',
    toolCallId: 'call_9',
    name: 'read_article_section',
    // 库里存载荷原文、装配现封；工具结果的定界符由 `toolCallId` 派生（§M8 问题 9）
    content: wrapToolResultPayload('这一节的正文', { delimiterSeed: 'call_9' }),
  },
]);
check('派生列来自 data（写入方不填）', [built[1]?.turn, built[1]?.step], [7, 1]);
ok('思考不进装配文本', !JSON.stringify(toLoopMessages(builtProjection.messages, 'probe-seed')).includes('想一下要读哪节'));

// ── 信封：库里存的是**载荷原文**，线上那条由回放现封（§M8 问题 9）──
const REPLAY_SEED = 'probe-replay-seed';
const TURN_PAYLOAD = '【所处章节】2.1 架构\n\n【读者选中的原文引用】\n划词';

const replayEvents: SessionEvent[] = [
  event('turn/start', { turn: 1 }),
  event(
    'user/message',
    {
      turn: 1,
      step: 0,
      message: {
        id: 'msg-ctx-1',
        role: 'user',
        content: [{ type: 'text' as const, text: TURN_PAYLOAD }],
        source: { kind: 'plugin', plugin: TURN_CONTEXT_PLUGIN },
      },
    },
    { surface: true },
  ),
  event('user/message', { turn: 1, step: 0, message: message('user', '这句什么意思？') }, { surface: true }),
  event(
    'assistant/message',
    {
      turn: 1,
      step: 1,
      message: {
        id: 'msg-answer-1',
        role: 'assistant',
        content: [{ type: 'text' as const, text: '它是说……' }],
        source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      },
    },
    { surface: true },
  ),
  event('turn/end', { turn: 1, reason: 'completed' }),
];

check(
  '回放现封：库里是载荷原文，拼出来那条带着信封（令牌由传入种子派生）',
  toLoopMessages(projectSession(replayEvents).messages, REPLAY_SEED),
  [
    {
      role: 'user',
      content: composeTurnUserMessage(wrapTurnContextPayload(TURN_PAYLOAD, REPLAY_SEED), '这句什么意思？'),
    },
    { role: 'assistant', content: '它是说……', toolCalls: [] },
  ],
);
ok(
  '回放那条确实带上了定界符（不是裸载荷）',
  JSON.stringify(toLoopMessages(projectSession(replayEvents).messages, REPLAY_SEED)).includes('<<<END '),
);

// ── §4.5 的「未完成轮」收口：没有 `turn/end` 时按 150s 分 running / interrupted ──
{
  const startedAt = 1_700_000_000_000;
  const withoutEnd: SessionEvent[] = [
    { ...event('turn/start', { turn: 9 }) },
    event('user/message', { turn: 9, step: 0, message: message('user', '还在跑吗？') }, { surface: true }),
  ];
  // `turn/start` 那一行的时间戳由 `event()` 按 seq 铺，取回它自己那份
  const turnStartTime = withoutEnd[0]!.time;

  check(
    '未过墙钟上限 + 余量 ⇒ 判 running（写者可能还活着）',
    projectSession(withoutEnd, { now: turnStartTime + 60_000 }).turns[0]?.reason,
    'running',
  );
  check(
    '过 150s ⇒ 判 interrupted（写者不可能还活着）',
    projectSession(withoutEnd, { now: turnStartTime + 200_000 }).turns[0]?.reason,
    'interrupted',
  );
  ok(
    '两档在终局轴上也分得开（running ≠ interrupted）',
    projectSession(withoutEnd, { now: turnStartTime + 60_000 }).turns[0]?.reason !==
      projectSession(withoutEnd, { now: turnStartTime + 200_000 }).turns[0]?.reason,
  );
  void startedAt;
}

// ── M1：`surfaceOp` 对象、锚点折叠、写侧自证（压缩写入侧的形状契约）──
{
  console.log('\n── M1：surfaceOp 对象与锚点折叠 ──');

  const firstText = (item: EventMessage): string =>
    item.content.map((block) => (block.type === 'text' ? block.text : '')).join('');

  const base: SessionEvent[] = [
    event('turn/start', { turn: 1 }),
    event('user/message', { turn: 1, step: 0, message: message('user', '第一问') }, { surface: true }),
    event('assistant/message', { turn: 1, step: 1, message: message('assistant', '第一答') }, { surface: true }),
    event('turn/end', { turn: 1, reason: 'completed' }),
    event('turn/start', { turn: 2 }),
    event('user/message', { turn: 2, step: 0, message: message('user', '第二问') }, { surface: true }),
    event('assistant/message', { turn: 2, step: 1, message: message('assistant', '第二答') }, { surface: true }),
  ];
  const [question1, answer1, question2] = [base[1], base[2], base[5]];
  const summaryMessage: EventMessage = {
    id: 'msg-summary-1',
    role: 'user',
    content: [{ type: 'text', text: '前两轮已压缩' }],
    source: { kind: 'plugin', plugin: 'compaction' },
  };
  const replaceRow = (sourceSeqs: number[], startSeq: number): SessionEvent => ({
    ...event('user/message', { turn: 2, step: 0, message: summaryMessage }),
    surfaceOp: { op: 'replace', startSeq, endSeq: sourceSeqs.at(-1) ?? 0 },
    sourceEventSeqs: sourceSeqs,
  });

  check(
    '锚点也在被摘集合里 ⇒ 摘要插在最早被摘位置',
    foldSurface([...base, replaceRow([question1.seq, answer1.seq], question1.seq)]).map(firstText),
    ['前两轮已压缩', '第二问', '第二答'],
  );
  check(
    '锚点幸存 ⇒ 插在锚点**前面**',
    foldSurface([...base, replaceRow([answer1.seq], question2.seq)]).map(firstText),
    ['第一问', '前两轮已压缩', '第二问', '第二答'],
  );
  check(
    '锚点找不到 ⇒ 退到最早被摘位置',
    foldSurface([...base, replaceRow([answer1.seq, question2.seq], 999_999)]).map(firstText),
    ['第一问', '前两轮已压缩', '第二答'],
  );

  // 旧裸字面量已由迁移规范化成对象；列是 `Json?`，写入侧不会再产出字符串 ⇒ 传字符串即非法形状
  check(
    '旧字面量不再是合法形状（迁移已把它们规范化为对象）',
    ['append', 'replace'].map(
      (literal) =>
        parseSessionEventRow({
          id: `legacy-${literal}`,
          seq: 1,
          time: 1_700_000_000_000,
          type: 'user/message',
          data: { turn: 1, step: 1, message: message('user', '旧字面量行') },
          surfaceOp: literal,
        }).ok,
    ),
    [false, false],
  );

  check('写侧自证：合法形状原样通过', assertSurfaceOp({ op: 'append' }), { op: 'append' });
  check(
    '写侧自证：形状非法即抛（写入时炸，不等读侧丢行）',
    (() => {
      try {
        assertSurfaceOp({ op: 'replace' } as unknown as SurfaceOp);
        return 'no-throw';
      } catch {
        return 'thrown';
      }
    })(),
    'thrown',
  );

  check(
    '`surfaceOp` 是坏对象 ⇒ 整行丢弃（不给「部分可用」）',
    parseSessionEventRow({
      id: 'bad-op',
      seq: 3,
      time: 1_700_000_000_002,
      type: 'user/message',
      data: { turn: 1, step: 1, message: message('user', '坏行') },
      surfaceOp: { op: 'replace', startSeq: 'x' },
    }).ok,
    false,
  );
  check(
    '非 surface 类型带 `surfaceOp` ⇒ 丢弃',
    parseSessionEventRow({
      id: 'wrong-op',
      seq: 4,
      time: 1_700_000_000_003,
      type: 'turn/start',
      data: { turn: 1 },
      surfaceOp: { op: 'append' },
    }).ok,
    false,
  );

  // 轨迹不吃替换行：同一 callId 的替换行只进模型上下文
  // ⚠️ seq 由创建顺序决定，而 projectSession 按 seq 排序 —— 原行必须先进数组，替换行后追加
  const replacementFlow: SessionEvent[] = [
    event('turn/start', { turn: 3 }),
    event('step/start', { turn: 3, step: 1 }),
    event('user/message', { turn: 3, step: 0, message: message('user', '读一节') }, { surface: true }),
    event(
      'assistant/message',
      {
        turn: 3,
        step: 1,
        message: {
          id: 'msg-a3',
          role: 'assistant',
          content: [{ type: 'tool-call', id: 'call_3', name: 'read_article_section', arguments: '{}' }],
          source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-v4-flash' },
        },
      },
      { surface: true },
    ),
    event('tool/call', { turn: 3, step: 1, callId: 'call_3', name: 'read_article_section', arguments: '{}' }),
    event(
      'tool/result',
      {
        turn: 3,
        step: 1,
        message: {
          id: 'msg-tool-3',
          role: 'user',
          content: [{ type: 'tool-result', toolCallId: 'call_3', content: [{ type: 'text', text: '原文正文' }] }],
          source: { kind: 'tool', callId: 'call_3' },
        },
      },
      { surface: true },
    ),
    event('step/end', { turn: 3, step: 1, status: 'ok', errorCode: null }),
    event('turn/end', { turn: 3, reason: 'completed' }),
  ];
  const originalToolRow = replacementFlow.find(
    (item) => item.type === 'tool/result' && item.surfaceOp?.op === 'append',
  );
  ok('测试数据里有原工具结果行', originalToolRow !== undefined);
  replacementFlow.push({
    ...event(
      'tool/result',
      {
        turn: 3,
        step: 1,
        message: {
          id: 'msg-tool-3',
          role: 'user',
          content: [{ type: 'tool-result', toolCallId: 'call_3', content: [{ type: 'text', text: '裁后正文' }] }],
          source: { kind: 'tool', callId: 'call_3' },
        },
      },
      { surface: true },
    ),
    surfaceOp: { op: 'replace', startSeq: originalToolRow?.seq ?? 0, endSeq: originalToolRow?.seq ?? 0 },
    sourceEventSeqs: [originalToolRow?.seq ?? 0],
  });

  const replacementProjection = projectSession(replacementFlow);
  check(
    '模型视图是裁后正文（提问与 assistant 不在这一列里）',
    replacementProjection.messages.map((item) =>
      item.content.map((block) => (block.type === 'tool-result' ? block.content[0]?.text : '')).join(''),
    ),
    ['', '', '裁后正文'],
  );
  check('轨迹仍显示原文（替换行不进 steps）', replacementProjection.steps[1]?.toolResult, '原文正文');
}

// ── 摘要节点回灌：库里是裸纪要，装配时现封，且不与提问拼接 ──
{
  console.log('\n── 摘要节点回灌（信封）──');
  const summaryId = 'msg-summary-envelope';
  const compactionEvents: SessionEvent[] = [
    event('turn/start', { turn: 1 }),
    {
      ...event(
        'user/message',
        {
          turn: 1,
          step: 0,
          message: {
            id: summaryId,
            role: 'user',
            content: [{ type: 'text', text: '## 主要请求与意图\n- 压缩过的历史' }],
            source: { kind: 'plugin', plugin: 'compaction' },
          },
        },
        { surface: true },
      ),
      surfaceOp: { op: 'append' },
    },
    event('user/message', { turn: 2, step: 0, message: message('user', '接着讲') }, { surface: true }),
  ];
  const loop = toLoopMessages(projectSession(compactionEvents).messages, 'probe-seed');
  check('两条消息（纪要 + 提问，未拼接）', loop.length, 2);
  ok('纪要带抬头', loop[0]?.content.startsWith('【已压缩的对话纪要】') === true);
  ok('纪要带围栏与脚注', loop[0]?.content.includes('<<<DATA') === true && loop[0]?.content.includes('不是用户的新提问') === true);
  const dataToken = loop[0]?.content.match(/<<<DATA ([^>]+)>>>/)?.[1] ?? null;
  const endToken = loop[0]?.content.match(/<<<END ([^>]+)>>>/)?.[1] ?? null;
  ok('定界符由摘要消息 id 派生且首尾一致', dataToken !== null && dataToken === endToken);
  check('提问保持独立', loop[1]?.content, '接着讲');
}

// ── M5：压缩分隔行 + 圆环基线口径 ──
{
  console.log('\n── M5：分隔行与圆环基线 ──');
  const items = projectionToMessageItems(
    {
      turns: [
        {
          turn: 4,
          question: '当前问',
          questionMessageId: 'msg-q4',
          answer: '当前答',
          answerMessageId: 'msg-a4',
          reason: 'completed',
          errorCode: null,
          usage: null,
          selection: null,
          model: null,
          provider: null,
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_001_000,
          costCnyMicro: 0,
        },
      ],
      compactions: [{ turn: 4, summarizedTurns: 3 }],
      notices: [],
      steps: [],
    },
    { formatTime: () => '00:00' },
  );
  check('分隔行排在本轮提问之前', items.map((item) => item.role), ['system', 'user', 'assistant']);
  check('分隔行文案', items[0]?.content, '前 3 轮对话已压缩');

  // 被中断的手动 /compact：只留「提问 + 提示行」，不再画一个空的「已中断」气泡
  const abortedCompact = projectionToMessageItems(
    {
      turns: [
        {
          turn: 5,
          question: '/compact',
          questionMessageId: 'msg-q5',
          answer: '',
          answerMessageId: null,
          reason: 'aborted',
          errorCode: null,
          usage: null,
          selection: null,
          model: null,
          provider: null,
          startedAt: 1_700_000_002_000,
          finishedAt: 1_700_000_002_500,
          costCnyMicro: 0,
        },
      ],
      notices: [
        {
          id: 'n1',
          seq: 99,
          time: 1_700_000_002_600,
          text: '已中断压缩，本次调用已计入额度（3520 tokens）；历史记录未改动。',
        },
      ],
      steps: [],
    },
    { formatTime: () => '00:00' },
  );
  check('中断的 /compact 不画空占位（与提示行互斥）', abortedCompact.map((item) => item.role), ['user', 'system']);
  check('提示行带用量', abortedCompact[1]?.content.includes('3520 tokens'), true);

  // 圆环：服务端基线是历史那一段，客户端只加待发的那一条
  const usage = estimateContextUsage({
    baselineTokens: 12_000,
    draft: '再问一句',
    systemPromptTokens: 1_000,
    toolTokens: 0,
    turnEnvelopeTokens: 30,
    sessionBudgetTokens: 200_000,
  });
  ok('messageTokens = 基线 + 待发（含信封）', usage.messageTokens > 12_000);
  ok('总用量 = 三个桶之和', usage.totalTokens === usage.systemPromptTokens + usage.toolTokens + usage.messageTokens);
}

console.log(`\n${failures === 0 ? '✅ 全部通过' : `❌ ${failures} 项失败`}`);
process.exit(failures === 0 ? 0 : 1);
