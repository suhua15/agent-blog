/**
 * 工具裁剪的**真库探针**：一条超长工具结果 → `runToolPrune` → 断言两行/条、折叠、身份、幂等。
 * 用法：`DATABASE_URL=file:/…/prisma/dev.db pnpm exec tsx scripts/probe-tool-prune-db.mts`
 * 需要库里至少有一个用户（会话行挂 `userId` 外键）；跑完删掉临时会话（事件级联清除）。
 */

import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { COST_MODEL } from '@/agent/context/tokenEstimate';
import { createLoopDriver } from '@/agent/driver/loopDriver';
import { runToolPrune } from '@/agent/driver/toolPrune';
import { DEFAULT_COMPACTION_CONFIG } from '@/agent/quota/budget';
import { DEFAULT_FREE_BUDGET_CONFIG } from '@/agent/quota/budgetSettings';
import type { LoopMessage } from '@/agent/loop/agentLoop';
import { createClientGeneratedId } from '@/agent/events/steps';
import { projectSession } from '@/agent/events/sessionProjection';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import { writeSessionEvents } from '@/agent/events/writer';
import { loadSessionEvents } from '@/agent/session/readModels';

const LONG_TEXT = 'A'.repeat(3_820);
const SESSION_ID = `probe-prune-${randomUUID()}`;
const TRIGGER_SESSION_ID = `probe-trigger-${randomUUID()}`;

let failures = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  if (!same) failures += 1;
  console.log(
    `${same ? '✅' : '❌'} ${label}${same ? '' : `\n     got: ${JSON.stringify(actual)}\n     want: ${JSON.stringify(expected)}`}`,
  );
}

function ok(label: string, condition: boolean): void {
  if (!condition) failures += 1;
  console.log(`${condition ? '✅' : '❌'} ${label}`);
}

/** 一行事件（坐标由 `data` 里的 turn/step 派生，与写入器一致） */
function row(type: SessionEventInput['type'], data: unknown, surface = false): SessionEventInput {
  return {
    id: createClientGeneratedId(),
    type,
    time: Date.now(),
    data,
    ...(surface ? { surfaceOp: { op: 'append' as const } } : {}),
  } as SessionEventInput;
}

async function main(): Promise<void> {
  const user = await prisma.user.findFirst({ select: { id: true } });
  if (!user) {
    console.log('⚠️ 库里没有用户，跳过（本探针需要一个可挂靠的 userId）');
    return;
  }

  try {
    await prisma.askSession.create({ data: { id: SESSION_ID, envelopeSeed: randomUUID(), userId: user.id } });

    const rows: SessionEventInput[] = [
      row('turn/start', { turn: 1 }),
      row('step/start', { turn: 1, step: 1 }),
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
        {
          turn: 1,
          step: 0,
          message: { id: 'msg-q', role: 'user', content: [{ type: 'text', text: '这次讲了什么？' }], source: { kind: 'user' } },
        },
        true,
      ),
      row(
        'assistant/message',
        {
          turn: 1,
          step: 1,
          message: {
            id: 'msg-a',
            role: 'assistant',
            content: [
              { type: 'text', text: '我读一下这一节。' },
              { type: 'tool-call', id: 'call_1', name: 'read_article_section', arguments: '{}' },
            ],
            source: { kind: 'model', provider: 'probe', model: 'probe' },
          },
        },
        true,
      ),
      row('tool/call', { turn: 1, step: 1, callId: 'call_1', name: 'read_article_section', arguments: '{}' }),
      row(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            id: 'msg-tool',
            role: 'user',
            content: [{ type: 'tool-result', toolCallId: 'call_1', content: [{ type: 'text', text: LONG_TEXT }] }],
            source: { kind: 'tool', callId: 'call_1' },
          },
          error: { name: 'ReadError', code: 'probe' },
          meta: { card: 'probe' },
        },
        true,
      ),
      row('step/end', { turn: 1, step: 1, status: 'ok', errorCode: null }),
      row('turn/end', { turn: 1, reason: 'completed' }),
    ];
    await prisma.$transaction((tx) => writeSessionEvents(tx, SESSION_ID, rows));

    const before = await loadSessionEvents(SESSION_ID);
    const original = before.find((event) => event.type === 'tool/result');
    ok('测试数据里有原工具结果行', original !== undefined);

    console.log('── 跑裁剪 ──');
    const outcome = await runToolPrune({ sessionId: SESSION_ID, headChars: 700, tailBudgetChars: 300, costModel: COST_MODEL });
    check('pruned = 1', outcome.pruned, 1);
    check('rowsWritten = 2（审计 + 替换）', outcome.rowsWritten, 2);

    const after = await loadSessionEvents(SESSION_ID);
    const audit = after.find((event) => event.type === 'compaction/prune');
    const replacement = after.find((event) => event.type === 'tool/result' && event.surfaceOp?.op === 'replace');
    ok('库里新增一条审计行', audit !== undefined);
    ok('库里新增一条替换行', replacement !== undefined);

    const auditData = audit?.data as
      | { turn: number; step: number; shadowedRange: { start: number; end: number }; shadowedSeqs: number[]; shadowedTokenCount: number }
      | undefined;
    check('审计行坐标 = 原工具结果', [auditData?.turn, auditData?.step], [1, 1]);
    check('审计行 shadowedSeqs = [原 seq]', auditData?.shadowedSeqs, [original?.seq]);
    check('审计行 shadowedRange 是单点标记', auditData?.shadowedRange, { start: original?.seq, end: original?.seq });
    ok('审计行记录了原 payload 的 token 估算', (auditData?.shadowedTokenCount ?? 0) > 0);

    const replacementData = replacement?.data as
      | { message: { id: string; content: Array<{ type: string; toolCallId?: string; content?: Array<{ text: string }>; isError?: boolean }> }; error?: unknown; meta?: unknown }
      | undefined;
    const replacementBlock = replacementData?.message.content[0];
    check('替换行 sourceEventSeqs = [原 seq]', replacement?.sourceEventSeqs, [original?.seq]);
    check('替换行 message.id 沿用旧 id', replacementData?.message.id, 'msg-tool');
    check('替换行 toolCallId 不变', replacementBlock?.toolCallId, 'call_1');
    check('替换行 error / meta 原样保留', [replacementData?.error, replacementData?.meta], [
      { name: 'ReadError', code: 'probe' },
      { card: 'probe' },
    ]);
    check('替换行正文长度严格 1,000', Array.from(replacementBlock?.content?.[0]?.text ?? '').length, 1_000);

    console.log('── 投影 ──');
    const projection = projectSession(after);
    const modelToolMessage = projection.messages.find((message) => message.source.kind === 'tool');
    const modelBlock = modelToolMessage?.content[0];
    check(
      '模型视图拿到裁后正文',
      modelBlock?.type === 'tool-result' ? Array.from(modelBlock.content[0].text).length : null,
      1_000,
    );
    check('界面轨迹仍是原文', projection.steps.find((step) => step.kind === 'tool')?.toolResult, LONG_TEXT);
    check('配对仍平衡', projection.degraded, null);

    console.log('── 幂等 ──');
    const second = await runToolPrune({ sessionId: SESSION_ID, headChars: 700, tailBudgetChars: 300, costModel: COST_MODEL });
    check('再跑一次 pruned = 0（幂等）', second.pruned, 0);
    check('再跑一次没有新行', (await prisma.askSessionEvent.count({ where: { sessionId: SESSION_ID } })), after.length);
    console.log('\n── 触发（prepareStep）──');
    await prisma.askSession.create({
      data: { id: TRIGGER_SESSION_ID, envelopeSeed: randomUUID(), userId: user.id },
    });
    const triggerRows: SessionEventInput[] = rows.map((event) => ({ ...event, id: createClientGeneratedId() }));
    await prisma.$transaction((tx) => writeSessionEvents(tx, TRIGGER_SESSION_ID, triggerRows));

    const driver = createLoopDriver({
      sessionId: TRIGGER_SESSION_ID,
      userId: user.id,
      turn: 1,
      period: 'probe-period',
      sessionTurnToken: 'probe-token',
      reservation: {
        reservationId: 'probe-reservation',
        reservationTokens: 1_000,
        inputReservationChars: 1_000,
        period: 'probe-period',
      },
      channel: {
        model: { id: 'probe-model', apiModel: 'probe', provider: 'probe', displayName: '探针' },
        apiKey: 'probe',
        baseUrl: 'http://127.0.0.1:9',
      },
      pinnedModelId: null,
      selection: { heading: null, quote: null },
      articleTitle: null,
      article: { articleId: null },
      config: DEFAULT_FREE_BUDGET_CONFIG,
      envelopeSeed: 'probe-seed',
      fallbackInputTokens: 0,
      requestSignal: new AbortController().signal,
      io: { sendFrame: () => {}, closeStream: () => {} },
    });

    const beforeTrigger = await prisma.askSessionEvent.count({ where: { sessionId: TRIGGER_SESSION_ID } });
    // 水位以下（几个字的上下文）：什么都不该发生
    await driver.prepareStep({ messages: [{ role: 'user', content: '短' }], turn: 1, step: 1, signal: new AbortController().signal });
    check('水位以下不裁剪', await prisma.askSessionEvent.count({ where: { sessionId: TRIGGER_SESSION_ID } }), beforeTrigger);

    // 水位以上（典型值口径约 15 万 token > 20 万 × 0.65）：裁剪并把 messages 原地换成裁剪后的历史
    const messages: LoopMessage[] = [
      { role: 'system', content: '系统提示词' },
      { role: 'user', content: 'X'.repeat(600_000) },
    ];
    await driver.prepareStep({ messages, turn: 1, step: 2, signal: new AbortController().signal });
    check(
      '水位以上写入两行',
      await prisma.askSessionEvent.count({ where: { sessionId: TRIGGER_SESSION_ID } }),
      beforeTrigger + 2,
    );
    // 工具结果在 messages 里是「信封 + 载荷」：裁后正文 1,000，加信封仍远小于那条 60 万字的假消息
    check('重建后 messages 不再带那条超长消息', messages.some((message) => message.content.length > 2_000), false);
    check('重建后系统提示词仍在队首', messages[0]?.role, 'system');
    const rebuiltTool = messages.find((message) => message.role === 'tool');
    ok('重建后工具消息来自库（裁后正文）', rebuiltTool !== undefined);
    ok('重建后工具载荷已裁短（含省略标记）', (rebuiltTool?.content ?? '').includes('中段省略'));

    // 触发阈值来自配置：把水位抬到 1.0 后同样的上下文不再触发
    const quietDriver = createLoopDriver({
      sessionId: TRIGGER_SESSION_ID,
      userId: user.id,
      turn: 1,
      period: 'probe-period',
      sessionTurnToken: 'probe-token',
      reservation: { reservationId: 'probe-reservation', reservationTokens: 1_000, inputReservationChars: 1_000, period: 'probe-period' },
      channel: {
        model: { id: 'probe-model', apiModel: 'probe', provider: 'probe', displayName: '探针' },
        apiKey: 'probe',
        baseUrl: 'http://127.0.0.1:9',
      },
      pinnedModelId: null,
      selection: { heading: null, quote: null },
      articleTitle: null,
      article: { articleId: null },
      config: { ...DEFAULT_FREE_BUDGET_CONFIG, compaction: { ...DEFAULT_COMPACTION_CONFIG, triggerRatio: 0.95 } },
      envelopeSeed: 'probe-seed',
      fallbackInputTokens: 0,
      requestSignal: new AbortController().signal,
      io: { sendFrame: () => {}, closeStream: () => {} },
    });
    const beforeQuiet = await prisma.askSessionEvent.count({ where: { sessionId: TRIGGER_SESSION_ID } });
    await quietDriver.prepareStep({
      messages: [{ role: 'user', content: 'X'.repeat(600_000) }],
      turn: 1,
      step: 3,
      signal: new AbortController().signal,
    });
    check('水位 0.95 时同样上下文不触发', await prisma.askSessionEvent.count({ where: { sessionId: TRIGGER_SESSION_ID } }), beforeQuiet);
  } finally {
    await prisma.askSession.deleteMany({ where: { id: { in: [SESSION_ID, TRIGGER_SESSION_ID] } } });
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
