/**
 * 手动 `/compact` 的**流级探针**：走 `createServerTurnStream(manualCompact:true)` 的真实分支
 * （不跑循环、不裁剪），断言四行审计 + 回复 + `turn/end completed`，以及空历史时的「没有可压缩的内容」。
 * 用法：`DATABASE_URL=file:/…/prisma/dev.db pnpm exec tsx scripts/probe-compact-command.mts`
 */

import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { createServerTurnStream } from '@/agent/driver/serverTurnStream';
import { createClientGeneratedId } from '@/agent/events/steps';
import type { SessionEvent, SessionEventInput } from '@/agent/events/sessionEvents';
import { writeSessionEvents } from '@/agent/events/writer';
import { loadSessionEvents } from '@/agent/session/readModels';
import { projectSession, toLoopMessages } from '@/agent/events/sessionProjection';
import { DEFAULT_COMPACTION_CONFIG } from '@/agent/quota/budget';
import { DEFAULT_FREE_BUDGET_CONFIG } from '@/agent/quota/budgetSettings';
import type { ModelRouteResult } from '@/agent/types';
import type { TurnFrame } from '@/agent/stream/frames';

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

function sseOf(text: string): Response {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n` +
      'data: [DONE]\n\n',
  );
}

/** 先吐一段正文，第二次拉取时才断：复刻「模型已经产出半截纪要，用户点了停止」 */
function sseAbortAfterText(controller: AbortController): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(chunk) {
      chunk.enqueue(
        encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '## 主要请求与意图\n- 半截纪要' } }] })}\n\n`),
      );
    },
    pull(chunk) {
      controller.abort();
      chunk.error(new DOMException('aborted', 'AbortError'));
    },
  });
  return new Response(stream);
}

function stubFetch(next: () => Response): void {
  globalThis.fetch = (async () => next()) as typeof fetch;
}

let seq = 0;
function row(type: SessionEventInput['type'], data: unknown, surface = false): SessionEventInput {
  seq += 1;
  return {
    id: createClientGeneratedId(),
    type,
    time: 1_700_000_000_000 + seq,
    data,
    ...(surface ? { surfaceOp: { op: 'append' as const } } : {}),
  } as SessionEventInput;
}

const sessionIds: string[] = [];
const periods: string[] = [];

async function makeSession(userId: string, rows: SessionEventInput[]): Promise<string> {
  const id = `probe-compact-${randomUUID()}`;
  sessionIds.push(id);
  await prisma.askSession.create({ data: { id, envelopeSeed: randomUUID(), userId } });
  await prisma.$transaction((tx) => writeSessionEvents(tx, id, rows));
  return id;
}

/** 造一行额度 + 一笔在途持有（收尾会按 id 结清，没有它就只会打一条 no-match 警告） */
async function seedReservation(userId: string, period: string): Promise<string> {
  await prisma.askUserQuota.upsert({
    where: { userId_period: { userId, period } },
    update: {},
    create: { userId, period, limitTokens: DEFAULT_FREE_BUDGET_CONFIG.chargedTokensPerPeriod },
  });
  const reservation = await prisma.askUserQuotaReservation.create({
    data: { userId, period, tokens: 1_000, expiresAt: new Date(Date.now() + 600_000) },
  });
  return reservation.id;
}

/** 第 1 轮完整问答 + 第 2 轮（当前轮）提问 */
function historyRows(): SessionEventInput[] {
  return [
    row('turn/start', { turn: 1 }),
    row(
      'system/message',
      {
        turn: 1,
        step: 0,
        message: {
          id: 'msg-system',
          role: 'system',
          content: [{ type: 'text', text: '系统提示词' }],
          source: { kind: 'plugin', plugin: 'ask-system-prompt' },
        },
      },
      true,
    ),
    row(
      'user/message',
      { turn: 1, step: 0, message: { id: 'msg-q1', role: 'user', content: [{ type: 'text', text: '第一问' }], source: { kind: 'user' } } },
      true,
    ),
    row(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'msg-a1',
          role: 'assistant',
          content: [{ type: 'text', text: '第一答' }],
          source: { kind: 'model', provider: 'probe', model: 'probe' },
        },
      },
      true,
    ),
    row('turn/end', { turn: 1, reason: 'completed' }),
    row('turn/start', { turn: 2 }),
    row(
      'user/message',
      { turn: 2, step: 0, message: { id: 'msg-q2', role: 'user', content: [{ type: 'text', text: '/compact' }], source: { kind: 'user' } } },
      true,
    ),
  ];
}

/** 只有当前轮：没有可压缩的内容 */
function emptyHistoryRows(): SessionEventInput[] {
  return [
    row('turn/start', { turn: 1 }),
    row(
      'user/message',
      { turn: 1, step: 0, message: { id: 'msg-q-only', role: 'user', content: [{ type: 'text', text: '/compact' }], source: { kind: 'user' } } },
      true,
    ),
  ];
}

async function runStream(args: {
  sessionId: string;
  userId: string;
  turn: number;
  period: string;
  reservationId: string;
  channel: ModelRouteResult;
  signal?: AbortSignal;
}): Promise<TurnFrame[]> {
  const stream = createServerTurnStream({
    sessionId: args.sessionId,
    userId: args.userId,
    turn: args.turn,
    channel: args.channel,
    pinnedModelId: null,
    messages: [],
    envelopeSeed: 'probe-seed',
    manualCompact: true,
    selection: { quote: null, heading: null },
    articleTitle: null,
    article: { articleId: null },
    config: {
      ...DEFAULT_FREE_BUDGET_CONFIG,
      compaction: { ...DEFAULT_COMPACTION_CONFIG, triggerRatio: 0.65 },
    },
    period: args.period,
    fallbackInputTokens: 0,
    reservation: { reservationId: args.reservationId, reservationTokens: 1_000, inputReservationChars: 1_000, period: args.period },
    sessionTurnToken: 'probe-token',
    requestSignal: args.signal ?? new AbortController().signal,
  });
  const text = await new Response(stream).text();
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as TurnFrame);
}

async function main(): Promise<void> {
  const user = await prisma.user.findFirst({ select: { id: true } });
  if (!user) {
    console.log('⚠️ 库里没有用户，跳过（本探针需要一个可挂靠的 userId）');
    return;
  }

  const modelRow = await prisma.askFreeModel.create({
    data: { displayName: '探针模型', provider: 'probe', apiModel: 'probe-compact', monthlyCapTokens: 1_000_000 },
  });
  const channel: ModelRouteResult = {
    model: { id: modelRow.id, apiModel: 'probe-compact', provider: 'probe', displayName: '探针' },
    apiKey: 'probe',
    baseUrl: 'https://probe.test/v1',
  };

  try {
    console.log('── 有历史：压一次并回一句 ──');
    stubFetch(() => sseOf('## 主要请求与意图\n- 第一问的纪要'));
    const sessionA = await makeSession(user.id, historyRows());
    const periodA = `probe-compact-${randomUUID()}`;
    periods.push(periodA);
    const reservationA = await seedReservation(user.id, periodA);
    const beforeA = (await loadSessionEvents(sessionA)).length;
    const frames = await runStream({
      sessionId: sessionA,
      userId: user.id,
      turn: 2,
      period: periodA,
      reservationId: reservationA,
      channel,
    });

    check('帧类型（手动压缩没有模型调用 ⇒ 无 usage 帧）', frames.map((frame) => frame.type), ['meta', 'status', 'delta', 'done']);
    const status = frames.find((frame) => frame.type === 'status');
    ok('先说明「正在压缩」再等结果', status?.type === 'status' && status.text.includes('正在压缩'));
    const delta = frames.find((frame) => frame.type === 'delta');
    ok('delta 里是压缩结果', delta?.type === 'delta' && delta.text.includes('已压缩 1 轮对话'));
    const done = frames.find((frame) => frame.type === 'done');
    ok('done 带上回复的 messageId', done?.type === 'done' && done.messageId.length > 0);

    const events = (await loadSessionEvents(sessionA)).slice(beforeA);
    check(
      '新增行：审计三行 + 节点 + 回复 + 关轮（顺序即落库顺序）',
      events.map((event) => (event.surfaceOp?.op === 'replace' ? 'user/message(replace)' : event.type)),
      [
        'compaction/start',
        'compaction/summary',
        'user/message(replace)',
        'compaction/end',
        'assistant/message',
        'turn/end',
      ],
    );
    ok(
      '摘要节点是 replace 行',
      events.some((event) => event.type === 'user/message' && event.surfaceOp?.op === 'replace'),
    );
    ok('没有开步（手动压缩不占步号）', !events.some((event) => event.type === 'step/start'));
    const reply = events.find((event) => event.type === 'assistant/message');
    const replyData = reply?.data as { message?: { source?: { kind?: string; plugin?: string } } } | undefined;
    check('回复来源是 plugin（不是模型产出）', replyData?.message?.source, { kind: 'plugin', plugin: 'ask-compact' });
    const end = events.find((event) => event.type === 'turn/end');
    check('turn/end 原因', (end?.data as { reason?: string } | undefined)?.reason, 'completed');
    ok('回复不带 usage（没有模型调用）', (reply?.data as { usage?: unknown } | undefined)?.usage === undefined);

    console.log('\n── 空历史：没有可压缩的内容 ──');
    const sessionB = await makeSession(user.id, emptyHistoryRows());
    const periodB = `probe-compact-${randomUUID()}`;
    periods.push(periodB);
    const reservationB = await seedReservation(user.id, periodB);
    const emptyFrames = await runStream({
      sessionId: sessionB,
      userId: user.id,
      turn: 1,
      period: periodB,
      reservationId: reservationB,
      channel,
    });
    const emptyDelta = emptyFrames.find((frame) => frame.type === 'delta');
    check('回复说没有可压缩的内容', emptyDelta?.type === 'delta' ? emptyDelta.text : null, '没有可压缩的内容。');
    check(
      '不写任何压缩行',
      (await loadSessionEvents(sessionB)).filter((event) => event.type.startsWith('compaction/')).length,
      0,
    );
    console.log('\n── 用户中断：半截纪要作废，但已花的量要记账 + 一条界面提示 ──');
    const sessionC = await makeSession(user.id, historyRows());
    const periodC = `probe-compact-${randomUUID()}`;
    periods.push(periodC);
    const reservationC = await seedReservation(user.id, periodC);
    const abortController = new AbortController();
    stubFetch(() => sseAbortAfterText(abortController));
    const usedBeforeC = (await prisma.askFreeModel.findUnique({ where: { id: modelRow.id } }))?.monthlyUsedTokens ?? 0;
    const beforeC = (await loadSessionEvents(sessionC)).length;
    const abortedFrames = await runStream({
      sessionId: sessionC,
      userId: user.id,
      turn: 2,
      period: periodC,
      reservationId: reservationC,
      channel,
      signal: abortController.signal,
    });
    // 客户端已经断开 ⇒ `sendFrame` 丢弃后续帧（没有 done / delta）：这正是提示必须落库、
    // 靠刷新看到的原因，也是「中断不写 assistant 回复」在流上的表现
    check(
      '中断后只剩断开前发出的帧（无 delta、无 done）',
      abortedFrames.map((frame) => frame.type),
      ['meta', 'status'],
    );
    const abortedEvents = (await loadSessionEvents(sessionC)).slice(beforeC);
    check(
      '中断新增行：审计两行 + 界面提示 + 关轮',
      abortedEvents.map((event) => event.type),
      ['compaction/start', 'compaction/end', 'app/notice', 'turn/end'],
    );
    ok('没有摘要节点（历史未改动）', !abortedEvents.some((event) => event.type === 'user/message' && event.surfaceOp?.op === 'replace'));
    const abortedEnd = abortedEvents.find((event) => event.type === 'compaction/end') as
      | SessionEvent<'compaction/end'>
      | undefined;
    ok('end 记 aborted', abortedEnd?.data.aborted === true && abortedEnd.data.errorCode === 'aborted');
    ok('中断也扣了池子用量', ((await prisma.askFreeModel.findUnique({ where: { id: modelRow.id } }))?.monthlyUsedTokens ?? 0) > usedBeforeC);
    const notice = abortedEvents.find((event) => event.type === 'app/notice');
    const noticeText = (notice?.data as { text?: string } | undefined)?.text ?? '';
    ok('界面提示说明已计费', noticeText.includes('已中断压缩') && noticeText.includes('已计入额度'));
    ok('turn/end 原因是中断', (abortedEvents.find((event) => event.type === 'turn/end')?.data as { reason?: string } | undefined)?.reason === 'aborted');
    const loopMessages = toLoopMessages(projectSession(await loadSessionEvents(sessionC)).messages, 'probe-seed');
    ok(
      '提示行不进装配（不会发给模型）',
      !loopMessages.some((message) => JSON.stringify(message.content).includes('已中断压缩')),
    );

  } finally {
    await prisma.askSession.deleteMany({ where: { id: { in: sessionIds } } });
    await prisma.askUserQuota.deleteMany({ where: { userId: user.id, period: { in: periods } } });
    await prisma.askFreeModel.deleteMany({ where: { id: modelRow.id } });
    await prisma.$disconnect();
  }
}

main()
  .then(() => {
    console.log(`\n${failures === 0 ? '✅ 全部通过' : `❌ ${failures} 项失败`}`);
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((error: unknown) => {
    console.error('❌ 探针执行失败（需要可写的 DATABASE_URL）:', error);
    process.exit(1);
  });
