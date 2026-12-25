/**
 * 摘要执行器的**真库探针**：四行落库、折叠、计费、幂等、截断标记、额度不足跳过、失败收口。
 * 用法：`DATABASE_URL=file:/…/prisma/dev.db pnpm exec tsx scripts/probe-summary-compaction-db.mts`
 * 上游用 `stubFetch` 顶掉（不发真请求）；跑完删掉临时会话与探针周期的额度行。
 */

import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { createClientGeneratedId } from '@/agent/events/steps';
import type { SessionEvent, SessionEventInput } from '@/agent/events/sessionEvents';
import { writeSessionEvents } from '@/agent/events/writer';
import { runSummaryCompaction } from '@/agent/driver/summaryCompaction';
import { projectSession } from '@/agent/events/sessionProjection';
import { loadSessionEvents } from '@/agent/session/readModels';
import { DEFAULT_FREE_BUDGET_CONFIG } from '@/agent/quota/budgetSettings';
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


function sseOf(text: string, finishReason = 'stop', outputTokens = 40): Response {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ finish_reason: finishReason }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: outputTokens } })}\n\n` +
      'data: [DONE]\n\n',
  );
}

/** 只吐思考、正文为空的 SSE（复刻 deepseek-reasoner 把 max_tokens 全烧在 reasoning 上） */
function sseReasoningOnly(totalOutputTokens: number, reasoningTokens: number): Response {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '让我先想想要怎么总结……' } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ finish_reason: 'length' }] })}\n\n` +
      `data: ${JSON.stringify({
        choices: [],
        usage: { prompt_tokens: 120, completion_tokens: totalOutputTokens, completion_tokens_details: { reasoning_tokens: reasoningTokens } },
      })}\n\n` +
      'data: [DONE]\n\n',
  );
}

/** 吐一段正文后就中断的 SSE：复刻「用户点停止时模型已经产出半截纪要」 */
function sseAbortAfterText(controller: AbortController): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    // 第一块先让正文到账，第二次拉取时才断 —— 这样才测到「已经产出半截纪要」那条路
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

/** 顶掉全局 fetch：每次调用都按 `next` 回话（执行器只发一次请求） */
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

/** 一轮完整问答（turn/start + 提问 + 回答 + turn/end）；`questionTurn` 用来区分「当前轮」 */
function turnRows(turn: number, question: string, answer: string): SessionEventInput[] {
  return [
    row('turn/start', { turn }),
    row('step/start', { turn, step: 1 }),
    row(
      'user/message',
      {
        turn,
        step: 0,
        message: { id: `msg-q-${turn}`, role: 'user', content: [{ type: 'text', text: question }], source: { kind: 'user' } },
      },
      true,
    ),
    row(
      'assistant/message',
      {
        turn,
        step: 1,
        message: {
          id: `msg-a-${turn}`,
          role: 'assistant',
          content: [{ type: 'text', text: answer }],
          source: { kind: 'model', provider: 'probe', model: 'probe' },
        },
      },
      true,
    ),
    row('step/end', { turn, step: 1, status: 'ok', errorCode: null }),
    row('turn/end', { turn, reason: 'completed' }),
  ];
}

const sessionIds: string[] = [];
const periods: string[] = [];

async function makeSession(userId: string, rows: SessionEventInput[]): Promise<string> {
  const id = `probe-summary-${randomUUID()}`;
  sessionIds.push(id);
  await prisma.askSession.create({ data: { id, envelopeSeed: randomUUID(), userId } });
  await prisma.$transaction((tx) => writeSessionEvents(tx, id, rows));
  return id;
}

async function main(): Promise<void> {
  const user = await prisma.user.findFirst({ select: { id: true } });
  if (!user) {
    console.log('⚠️ 库里没有用户，跳过（本探针需要一个可挂靠的 userId）');
    return;
  }

  // 结算会按 `channel.model.id` 记池子用量（`AskFreeModel` 必须存在），所以探针自建一行临时模型
  const modelRow = await prisma.askFreeModel.create({
    data: { displayName: '探针模型', provider: 'probe', apiModel: 'probe-summary', monthlyCapTokens: 1_000_000 },
  });
  const channel: ModelRouteResult = {
    model: { id: modelRow.id, apiModel: 'probe-summary', provider: 'probe', displayName: '探针' },
    apiKey: 'probe',
    baseUrl: 'https://probe.test/v1',
  };

  try {
    // 第 1 轮（可被压） + 第 2 轮（当前轮）；每个会话都要**新造**这些行（事件 id 是全局主键）
    const baseRows = (): SessionEventInput[] => [
      ...turnRows(1, '第一问：FTS5 怎么倒排？', '第一答：它按词建倒排表。'),
      ...turnRows(2, '当前问', ''),
    ];

    console.log('── 成功路径 ──');
    const sessionA = await makeSession(user.id, baseRows());
    const periodA = `probe-summary-${randomUUID()}`;
    periods.push(periodA);
    stubFetch(() => sseOf('## 主要请求与意图\n- 问 FTS5 的倒排原理'));
    const outcomeA = await runSummaryCompaction({
      userId: user.id,
      period: periodA,
      reservationId: 'probe-reservation',
      channel,
      sessionId: sessionA,
      turn: 2,
      triggerRatio: 0.65,
      summaryMaxTokens: 2_048,
      articleTitle: 'Float32浮点数字节存储形式',
      config: DEFAULT_FREE_BUDGET_CONFIG,
      events: await loadSessionEvents(sessionA),
      signal: new AbortController().signal,
    });
    check('状态 ok', outcomeA.status, 'ok');
    ok('未被截断', outcomeA.status === 'ok' && outcomeA.truncated === false);

    const eventsA = await loadSessionEvents(sessionA);
    check(
      '四行审计齐备',
      eventsA.filter((event) => event.type.startsWith('compaction/')).map((event) => event.type),
      ['compaction/start', 'compaction/summary', 'compaction/end'],
    );
    const nodeA = eventsA.find((event) => event.type === 'user/message' && event.surfaceOp?.op === 'replace');
    const summaryA = eventsA.find((event) => event.type === 'compaction/summary');
    const summaryData = summaryA?.data as
      | { startSeq: number; endSeq: number; shadowedSeqs: number[]; summarizedTurns: number; errorCode: string | null; summaryUsage: { model: string } }
      | undefined;
    ok('摘要节点是 replace 行', nodeA !== undefined);
    check('遮蔽集合 = 第 1 轮的 2 条 surface 行', summaryData?.shadowedSeqs.length, 2);
    check('轮数按 turn/start 数（1 轮）', summaryData?.summarizedTurns, 1);
    check('摘要用量记到了实际通道', summaryData?.summaryUsage.model, 'probe-summary');
    check('成功时 errorCode 为 null', summaryData?.errorCode, null);

    const projectionA = projectSession(eventsA);
    ok(
      '模型视图里第 1 轮已被纪要替换',
      projectionA.messages.some((message) => message.source.kind === 'plugin' && message.source.plugin === 'compaction'),
    );
    ok(
      '第 1 轮的原文不再进模型视图',
      projectionA.messages.every((message) => !JSON.stringify(message.content).includes('第一答：它按词建倒排表。')),
    );

    const usageA = projectSession(eventsA).usage;
    ok('会话累计用量含摘要调用（输入 / 输出都 > 0）', usageA.inputTokens > 0 && usageA.outputTokens > 0);
    const turnUsageA = projectSession(eventsA).turns.find((turn) => turn.turn === 2)?.usage;
    ok('本轮用量也含摘要调用', (turnUsageA?.outputTokens ?? 0) > 0);

    const quotaA = await prisma.askUserQuota.findUnique({ where: { userId_period: { userId: user.id, period: periodA } } });
    ok('摘要花费已计入周期额度', (quotaA?.usedFreeTokens ?? 0) > 0);

    const again = await runSummaryCompaction({
      userId: user.id,
      period: periodA,
      reservationId: 'probe-reservation',
      channel,
      sessionId: sessionA,
      turn: 2,
      triggerRatio: 0.65,
      summaryMaxTokens: 2_048,
      articleTitle: 'Float32浮点数字节存储形式',
      config: DEFAULT_FREE_BUDGET_CONFIG,
      events: await loadSessionEvents(sessionA),
      signal: new AbortController().signal,
    });
    check('再摘一次无事可做', again.status === 'skipped' ? again.reason : again.status, 'nothing_to_compact');

    console.log('\n── 截断 ──');
    const sessionB = await makeSession(user.id, baseRows());
    periods.push(`probe-summary-${randomUUID()}`);
    stubFetch(() => sseOf('## 主要请求与意图\n- 写到一半被砍', 'length', 2_048));
    const outcomeB = await runSummaryCompaction({
      userId: user.id,
      period: periods[periods.length - 1],
      reservationId: 'probe-reservation',
      channel,
      sessionId: sessionB,
      turn: 2,
      triggerRatio: 0.65,
      summaryMaxTokens: 2_048,
      articleTitle: 'Float32浮点数字节存储形式',
      config: DEFAULT_FREE_BUDGET_CONFIG,
      events: await loadSessionEvents(sessionB),
      signal: new AbortController().signal,
    });
    check('截断仍按成功采用', outcomeB.status, 'ok');
    ok('结果标记 truncated', outcomeB.status === 'ok' && outcomeB.truncated === true);
    const summaryB = (await loadSessionEvents(sessionB)).find((event) => event.type === 'compaction/summary');
    check('审计行落 truncated', (summaryB?.data as { truncated?: true } | undefined)?.truncated, true);

    console.log('\n── 额度不足 ──');
    const sessionC = await makeSession(user.id, baseRows());
    const periodC = `probe-summary-${randomUUID()}`;
    periods.push(periodC);
    await prisma.askUserQuota.create({ data: { userId: user.id, period: periodC, limitTokens: 10 } });
    stubFetch(() => sseOf('不该被调用'));
    const outcomeC = await runSummaryCompaction({
      userId: user.id,
      period: periodC,
      reservationId: 'probe-reservation',
      channel,
      sessionId: sessionC,
      turn: 2,
      triggerRatio: 0.65,
      summaryMaxTokens: 2_048,
      articleTitle: 'Float32浮点数字节存储形式',
      config: DEFAULT_FREE_BUDGET_CONFIG,
      events: await loadSessionEvents(sessionC),
      signal: new AbortController().signal,
    });
    check('剩余额度不足 ⇒ 跳过', outcomeC.status === 'skipped' ? outcomeC.reason : outcomeC.status, 'quota');
    check('跳过时一行不写', (await loadSessionEvents(sessionC)).filter((event) => event.type.startsWith('compaction/')).length, 0);

    console.log('\n── 上游失败 ──');
    const sessionD = await makeSession(user.id, baseRows());
    periods.push(`probe-summary-${randomUUID()}`);
    stubFetch(() => new Response('upstream exploded', { status: 500 }));
    const outcomeD = await runSummaryCompaction({
      userId: user.id,
      period: periods[periods.length - 1],
      reservationId: 'probe-reservation',
      channel,
      sessionId: sessionD,
      turn: 2,
      triggerRatio: 0.65,
      summaryMaxTokens: 2_048,
      articleTitle: 'Float32浮点数字节存储形式',
      config: DEFAULT_FREE_BUDGET_CONFIG,
      events: await loadSessionEvents(sessionD),
      signal: new AbortController().signal,
    });
    check('失败返回 channel_error', outcomeD.status === 'failed' ? outcomeD.errorCode : outcomeD.status, 'channel_error');
    const eventsD = await loadSessionEvents(sessionD);
    check(
      '失败只写 start + end',
      eventsD.filter((event) => event.type.startsWith('compaction/')).map((event) => event.type),
      ['compaction/start', 'compaction/end'],
    );
    ok('失败不写摘要节点', !eventsD.some((event) => event.type === 'user/message' && event.surfaceOp?.op === 'replace'));
    const endD = eventsD.find((event) => event.type === 'compaction/end') as SessionEvent<'compaction/end'> | undefined;
    ok('上游一个 token 都没吐 ⇒ 不记用量（没证据证明花过钱）', endD?.data.summaryUsage === undefined);

    console.log('\n── 空正文（推理吃光预算）──');
    const sessionE = await makeSession(user.id, baseRows());
    periods.push(`probe-summary-${randomUUID()}`);
    stubFetch(() => sseReasoningOnly(2_050, 2_050));
    const outcomeE = await runSummaryCompaction({
      userId: user.id,
      period: periods[periods.length - 1],
      reservationId: 'probe-reservation',
      channel,
      sessionId: sessionE,
      turn: 2,
      triggerRatio: 0.65,
      summaryMaxTokens: 2_048,
      articleTitle: 'Float32浮点数字节存储形式',
      config: DEFAULT_FREE_BUDGET_CONFIG,
      events: await loadSessionEvents(sessionE),
      signal: new AbortController().signal,
    });
    check('空正文 ⇒ empty_summary', outcomeE.status === 'failed' ? outcomeE.errorCode : outcomeE.status, 'empty_summary');
    const endE = (await loadSessionEvents(sessionE)).find((event) => event.type === 'compaction/end');
    check('失败行记下上游判别证据与已花用量', endE?.data, {
      turn: 2,
      step: null,
      shadowedCount: 2,
      errorCode: 'empty_summary',
      finishReason: 'length',
      summaryUsage: {
        model: channel.model.apiModel,
        inputTokens: 120,
        outputTokens: 2_050,
        cacheReadTokens: 0,
        reasoningTokens: 2_050,
      },
    });

    console.log('\n── 用户中断：已产出半截纪要也不落库 ──');
    const sessionF = await makeSession(user.id, baseRows());
    periods.push(`probe-summary-${randomUUID()}`);
    const abortController = new AbortController();
    stubFetch(() => sseAbortAfterText(abortController));
    const usedBefore = (await prisma.askFreeModel.findUnique({ where: { id: modelRow.id } }))?.monthlyUsedTokens ?? 0;
    const outcomeF = await runSummaryCompaction({
      userId: user.id,
      period: periods[periods.length - 1],
      reservationId: 'probe-reservation',
      channel,
      sessionId: sessionF,
      turn: 2,
      triggerRatio: 0.65,
      summaryMaxTokens: 2_048,
      articleTitle: 'Float32浮点数字节存储形式',
      config: DEFAULT_FREE_BUDGET_CONFIG,
      events: await loadSessionEvents(sessionF),
      signal: abortController.signal,
    });
    check('中断 ⇒ outcome aborted', outcomeF.status, 'aborted');
    const eventsF = await loadSessionEvents(sessionF);
    check(
      '中断只写 start + end（半截纪要既不落库也不替换历史）',
      eventsF.filter((event) => event.type.startsWith('compaction/')).map((event) => event.type),
      ['compaction/start', 'compaction/end'],
    );
    ok('没有摘要节点', !eventsF.some((event) => event.type === 'user/message' && event.surfaceOp?.op === 'replace'));
    const endF = eventsF.find((event) => event.type === 'compaction/end') as
      | SessionEvent<'compaction/end'>
      | undefined;
    ok('end 记 aborted + 错误码', endF?.data.errorCode === 'aborted' && endF.data.aborted === true);
    const usedAfter = (await prisma.askFreeModel.findUnique({ where: { id: modelRow.id } }))?.monthlyUsedTokens ?? 0;
    ok('中断照样记账（上游已经花了 token）', usedAfter > usedBefore);
    ok(
      '中断行带已花用量（没有权威 usage ⇒ 标 estimated）',
      endF?.data.summaryUsage?.estimated === true &&
        (endF.data.summaryUsage?.inputTokens ?? 0) > 0 &&
        (endF.data.summaryUsage?.outputTokens ?? 0) > 0,
    );
    ok('池子用量与行上的数对得上', usedAfter - usedBefore ===
      (endF?.data.summaryUsage
        ? endF.data.summaryUsage.inputTokens - endF.data.summaryUsage.cacheReadTokens + endF.data.summaryUsage.outputTokens
        : -1));
    const quotaF = await prisma.askUserQuota.findUnique({
      where: { userId_period: { userId: user.id, period: periods[periods.length - 1] } },
    });
    ok('中断的花费也扣了周期额度', (quotaF?.usedFreeTokens ?? 0) > 0);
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
