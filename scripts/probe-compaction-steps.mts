/**
 * 两阶段接线的**真库探针**：水位以下不动作 → 裁剪 → 重算仍超才摘要 → 同一轮只摘一次。
 * 用法：`DATABASE_URL=file:/…/prisma/dev.db pnpm exec tsx scripts/probe-compaction-steps.mts`
 * 上游用 `stubFetch` 顶掉；跑完删掉临时会话、探针模型与探针周期的额度行。
 */

import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { createLoopDriver } from '@/agent/driver/loopDriver';
import { createClientGeneratedId } from '@/agent/events/steps';
import type { LoopMessage } from '@/agent/loop/agentLoop';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import { writeSessionEvents } from '@/agent/events/writer';
import { loadSessionEvents } from '@/agent/session/readModels';
import { DEFAULT_COMPACTION_CONFIG } from '@/agent/quota/budget';
import { DEFAULT_FREE_BUDGET_CONFIG } from '@/agent/quota/budgetSettings';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import type { ModelRouteResult } from '@/agent/types';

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
  const id = `probe-steps-${randomUUID()}`;
  sessionIds.push(id);
  await prisma.askSession.create({ data: { id, envelopeSeed: randomUUID(), userId } });
  await prisma.$transaction((tx) => writeSessionEvents(tx, id, rows));
  return id;
}

/** 一轮「大历史」：约 40k token 的中文正文（触发线 0.1 × 200k = 20k） */
function bigTurnRows(turn: number): SessionEventInput[] {
  const rows: SessionEventInput[] = [
    row(
      'system/message',
      {
        turn,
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
    row('turn/start', { turn }),
  ];
  for (let index = 0; index < 20; index += 1) {
    rows.push(
      row(
        'user/message',
        {
          turn,
          step: 0,
          message: { id: `msg-q-${turn}-${index}`, role: 'user', content: [{ type: 'text', text: `问题${index}：` + '字'.repeat(200) }], source: { kind: 'user' } },
        },
        true,
      ),
      row(
        'assistant/message',
        {
          turn,
          step: 1,
          message: {
            id: `msg-a-${turn}-${index}`,
            role: 'assistant',
            content: [{ type: 'text', text: '答：' + '字'.repeat(1_600) }],
            source: { kind: 'model', provider: 'probe', model: 'probe' },
          },
        },
        true,
      ),
    );
  }
  rows.push(row('turn/end', { turn, reason: 'completed' }));
  return rows;
}

/** 当前轮：只有提问（摘要范围里不该出现它） */
function currentTurnRows(turn: number): SessionEventInput[] {
  return [
    row('turn/start', { turn }),
    row(
      'user/message',
      {
        turn,
        step: 0,
        message: { id: `msg-q-${turn}`, role: 'user', content: [{ type: 'text', text: '当前问：接着讲。' }], source: { kind: 'user' } },
      },
      true,
    ),
  ];
}

async function main(): Promise<void> {
  const user = await prisma.user.findFirst({ select: { id: true } });
  if (!user) {
    console.log('⚠️ 库里没有用户，跳过（本探针需要一个可挂靠的 userId）');
    return;
  }

  const modelRow = await prisma.askFreeModel.create({
    data: { displayName: '探针模型', provider: 'probe', apiModel: 'probe-steps', monthlyCapTokens: 1_000_000 },
  });
  const channel: ModelRouteResult = {
    model: { id: modelRow.id, apiModel: 'probe-steps', provider: 'probe', displayName: '探针' },
    apiKey: 'probe',
    baseUrl: 'https://probe.test/v1',
  };

  const driverFor = (sessionId: string, period: string, config: FreeBudgetConfig) =>
    createLoopDriver({
      sessionId,
      userId: user.id,
      turn: 2,
      period,
      sessionTurnToken: 'probe-token',
      reservation: { reservationId: 'probe-reservation', reservationTokens: 1_000, inputReservationChars: 1_000, period },
      channel,
      pinnedModelId: null,
      selection: { heading: null, quote: null },
      articleTitle: null,
      article: { articleId: null },
      config,
      envelopeSeed: 'probe-seed',
      fallbackInputTokens: 0,
      requestSignal: new AbortController().signal,
      io: { sendFrame: () => {}, closeStream: () => {} },
    });

  const lowWatermarkConfig: FreeBudgetConfig = {
    ...DEFAULT_FREE_BUDGET_CONFIG,
    compaction: { ...DEFAULT_COMPACTION_CONFIG, triggerRatio: 0.1 },
  };

  try {
    console.log('── 水位以下：什么都不做 ──');
    const sessionQuiet = await makeSession(user.id, [...bigTurnRows(1), ...currentTurnRows(2)]);
    periods.push(`probe-steps-${randomUUID()}`);
    const quietDriver = driverFor(sessionQuiet, periods[periods.length - 1], lowWatermarkConfig);
    const quietMessages: LoopMessage[] = [{ role: 'user', content: '短' }];
    const beforeQuiet = (await loadSessionEvents(sessionQuiet)).length;
    await quietDriver.prepareStep({ messages: quietMessages, turn: 2, step: 1, signal: new AbortController().signal });
    check('没有新增行', (await loadSessionEvents(sessionQuiet)).length, beforeQuiet);

    console.log('\n── 水位以上：摘要一次，本轮不再摘 ──');
    stubFetch(() => sseOf('## 主要请求与意图\n- 讲 FTS5\n## 下一步\n- 继续讲'));
    const sessionBig = await makeSession(user.id, [...bigTurnRows(1), ...currentTurnRows(2)]);
    periods.push(`probe-steps-${randomUUID()}`);
    const driver = driverFor(sessionBig, periods[periods.length - 1], lowWatermarkConfig);
    const messages: LoopMessage[] = [
      { role: 'system', content: '系统提示词' },
      { role: 'user', content: 'X'.repeat(600_000) },
    ];
    await driver.prepareStep({ messages, turn: 2, step: 1, signal: new AbortController().signal });

    const eventsAfter = await loadSessionEvents(sessionBig);
    check(
      '写入四行（start / summary / end + 摘要节点）',
      eventsAfter.filter((event) => event.type.startsWith('compaction/') || event.surfaceOp?.op === 'replace').map((event) => event.type),
      ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'],
    );
    check('重建后的 messages 只剩三条', messages.length, 3);
    check('队首是系统提示词', messages[0]?.role, 'system');
    ok(
      '其中一条是带信封的纪要',
      messages.some((message) => message.content.includes('已压缩的对话纪要')),
    );
    ok('当前轮的提问还在', messages.some((message) => message.content.includes('当前问：接着讲。')));
    ok('被压掉的大历史不再进 messages', !messages.some((message) => message.role === 'assistant'));

    const beforeSecond = eventsAfter.length;
    await driver.prepareStep({ messages, turn: 2, step: 2, signal: new AbortController().signal });
    check('同一轮第二次检查不再摘要', (await loadSessionEvents(sessionBig)).length, beforeSecond);

    console.log('\n── 摘要关闭：只裁剪 ──');
    const longTool = 'T'.repeat(3_820);
    const sessionPruneOnly = await makeSession(user.id, [
      ...bigTurnRows(1),
      row('turn/start', { turn: 2 }),
      row('step/start', { turn: 2, step: 1 }),
      row(
        'assistant/message',
        {
          turn: 2,
          step: 1,
          message: {
            id: 'msg-a-tool',
            role: 'assistant',
            content: [{ type: 'tool-call', id: 'call_1', name: 'read_article_section', arguments: '{}' }],
            source: { kind: 'model', provider: 'probe', model: 'probe' },
          },
        },
        true,
      ),
      row('tool/call', { turn: 2, step: 1, callId: 'call_1', name: 'read_article_section', arguments: '{}' }),
      row(
        'tool/result',
        {
          turn: 2,
          step: 1,
          message: {
            id: 'msg-tool',
            role: 'user',
            content: [{ type: 'tool-result', toolCallId: 'call_1', content: [{ type: 'text', text: longTool }] }],
            source: { kind: 'tool', callId: 'call_1' },
          },
        },
        true,
      ),
    ]);
    periods.push(`probe-steps-${randomUUID()}`);
    const pruneConfig: FreeBudgetConfig = {
      ...lowWatermarkConfig,
      compaction: { ...lowWatermarkConfig.compaction, summaryEnabled: false },
    };
    const pruneDriver = driverFor(sessionPruneOnly, periods[periods.length - 1], pruneConfig);
    await pruneDriver.prepareStep({
      messages: [
        { role: 'system', content: '系统提示词' },
        { role: 'user', content: 'X'.repeat(600_000) },
      ],
      turn: 2,
      step: 1,
      signal: new AbortController().signal,
    });
    const pruneEvents = await loadSessionEvents(sessionPruneOnly);
    check(
      '只写裁剪的两行',
      pruneEvents.filter((event) => event.type.startsWith('compaction/')).map((event) => event.type),
      ['compaction/prune'],
    );
    ok(
      '替换行也在',
      pruneEvents.some((event) => event.type === 'tool/result' && event.surfaceOp?.op === 'replace'),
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
