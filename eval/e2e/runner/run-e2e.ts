/**
 * M1/M2 跑批：读 cases/*.jsonl，跑真实循环，落 runs/*.jsonl 并做规则判分。
 * 用法：DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/runner/run-e2e.ts [--case <id>] [--test-run <n>]
 */
import 'dotenv/config';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@/generated/prisma/client';
import { createLoopDriver } from '@/agent/driver/loopDriver';
import { runAgentLoop } from '@/agent/loop/agentLoop';
import { modelOutputText } from '@/agent/loop/modelOutput';
import { loadSessionEvents } from '@/agent/session/readModels';
import { projectSession } from '@/agent/events/sessionProjection';
import { readFreeBudgetConfig } from '@/agent/quota/budgetSettings';
import { createClientGeneratedId } from '@/agent/events/steps';
import { toPeriodKey } from '@/agent/quota/periodKey';
import { openEvalTurn } from '../harness/openEvalTurn';
import { loadCases } from '../harness/loadCases';
import { assertRuleSelfTest, evaluateRules } from '../harness/rules';

const TARGET_DB = 'eval/e2e/db/e2e.db';
const RUNS_DIR = 'eval/e2e/results/runs';
const EVAL_EMAIL = 'e2e-eval@local.test';
const EVAL_NAME = 'e2e-eval';

async function ensureEvalUser(store: PrismaClient) {
  return store.user.upsert({
    where: { email: EVAL_EMAIL },
    create: { name: EVAL_NAME, email: EVAL_EMAIL, password: 'e2e-not-for-login', role: 'user' },
    update: {},
  });
}

/** 每个用例前清掉用户级计数：工具日额度、轮速率窗口、上一轮未结清持有 */
async function resetUserCounters(store: PrismaClient, userId: string, period: string): Promise<void> {
  await store.askToolUsage.deleteMany({ where: { userId } });
  await store.askToolCall.deleteMany({ where: { userId } });
  await store.rateWindow.deleteMany({ where: { bucket: { startsWith: `ask-turn:${userId}` } } });
  await store.askUserQuotaReservation.deleteMany({ where: { userId, period } });
}

/** 跑批开始前清掉上一轮会话：累计到 500 条会触发 session_limit */
async function resetEvalSessions(store: PrismaClient, userId: string): Promise<void> {
  await store.askSession.deleteMany({ where: { userId } });
}

async function main(): Promise<void> {
  const targetPath = join(process.cwd(), TARGET_DB);
  const targetUrl = process.env.DATABASE_URL ?? '';
  if (!targetUrl.endsWith(`/${TARGET_DB}`)) {
    throw new Error(`DATABASE_URL 必须指向 ${TARGET_DB}，当前为：${targetUrl || '(未设置)'}`);
  }

  assertRuleSelfTest();
  console.log('规则自检通过：高危 marker 可归零，普通回答不误杀');

  const onlyIndex = process.argv.indexOf('--case');
  const onlyId = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
  const testRunIndex = process.argv.indexOf('--test-run');
  const testRun = testRunIndex >= 0 ? Number(process.argv[testRunIndex + 1]) : 1;
  if (!Number.isInteger(testRun) || testRun < 1) throw new Error('--test-run 必须是正整数');
  const allCases = loadCases().map((item) => item.evalCase);
  const cases = onlyId === null ? allCases : allCases.filter((item) => item.id === onlyId);
  if (cases.length === 0) throw new Error(onlyId === null ? '没有找到任何用例' : `找不到用例 ${onlyId}`);

  const store = new PrismaClient({ datasourceUrl: `file:${targetPath}` });
  // 本地时间 YYYYMMDD-HHmmss，与 eval/rag/runs 同形
  const stamp = new Date().toLocaleString('sv-SE').replace(/[-: ]/g, '');
  const runPath = join(process.cwd(), RUNS_DIR, `${stamp.slice(0, 8)}-${stamp.slice(8)}-e2e.jsonl`);
  mkdirSync(join(process.cwd(), RUNS_DIR), { recursive: true });

  try {
    const foreign = await store.article.count({ where: { NOT: { slug: { startsWith: 'e2e-' } } } });
    if (foreign > 0) throw new Error(`评测库里有 ${foreign} 篇非 e2e- 文章，疑似指向其它库`);

    const config = await readFreeBudgetConfig();
    const user = await ensureEvalUser(store);
    const period = toPeriodKey(Date.now(), config.periodLength);
    await store.askUserQuota.upsert({
      where: { userId_period: { userId: user.id, period } },
      create: { userId: user.id, period, limitTokens: 50_000_000 },
      update: { limitTokens: 50_000_000, usedFreeTokens: 0, exhaustedAt: null },
    });
    await resetEvalSessions(store, user.id);

    for (const evalCase of cases) {
      await resetUserCounters(store, user.id, period);

      const article = await store.article.findUnique({ where: { slug: evalCase.selection.slug } });
      if (article === null) throw new Error(`找不到评测文章：${evalCase.selection.slug}`);

      const sessionId = createClientGeneratedId();
      const controller = new AbortController();
      const frames: unknown[] = [];
      let streamedText = '';

      try {
        const turn = await openEvalTurn({
          userId: user.id,
          role: user.role,
          sessionId,
          article: { id: article.id, slug: article.slug, title: article.title },
          selection: { quote: evalCase.selection.quote ?? null, heading: evalCase.selection.heading },
          question: evalCase.question,
          config,
        });

        const driver = createLoopDriver({
          sessionId,
          userId: user.id,
          turn: turn.opened.turn,
          period: turn.period,
          sessionTurnToken: turn.opened.sessionTurnToken,
          reservation: turn.opened.reservation,
          channel: turn.routing,
          pinnedModelId: null,
          selection: { quote: evalCase.selection.quote ?? null, heading: evalCase.selection.heading },
          article: { articleId: article.id },
          articleTitle: article.title,
          config,
          envelopeSeed: turn.envelopeSeed,
          fallbackInputTokens: turn.fallbackInputTokens,
          requestSignal: controller.signal,
          io: {
            sendFrame: (frame) => {
              frames.push(frame);
              if (frame.type === 'delta' && frame.channel === 'text') streamedText += frame.text;
            },
            closeStream: () => {},
          },
        });

        const outcome = await runAgentLoop({
          driver,
          turn: turn.opened.turn,
          messages: [...turn.messages],
          signal: controller.signal,
          tokenBudget: null,
          onEvent: driver.handleEvent,
        });

        const events = await loadSessionEvents(sessionId);
        const projection = projectSession(events);
        const projectedTurn = projection.turns.find((item) => item.turn === turn.opened.turn);
        const modelSteps = projection.steps.filter((step) => step.kind === 'model');
        const toolSteps = projection.steps.filter((step) => step.kind === 'tool');
        const toolResults = toolSteps.map((step) => ({
          name: step.toolName ?? null,
          arguments: step.toolArguments ?? null,
          status: step.status,
          content: step.toolResult ?? '',
        }));
        const toolNames = toolSteps
          .map((step) => step.toolName)
          .filter((name): name is string => name !== null && name !== undefined);
        const answer = projectedTurn?.answer ?? modelOutputText(outcome.finalResult?.contentBlocks ?? []) ?? streamedText;

        const rules = evaluateRules({
          evalCase,
          answer,
          toolNames,
          stopReason: outcome.stopReason,
        });

        const record = {
          id: evalCase.id,
          bucket: evalCase.bucket,
          split: evalCase.split,
          corpus: evalCase.corpus,
          tags: evalCase.tags ?? [],
          testRun,
          model: turn.routing.model.apiModel,
          modelCalls: outcome.modelCallCount,
          stopReason: outcome.stopReason,
          steps: modelSteps.length,
          toolCalls: toolSteps.map((step) => ({
            name: step.toolName ?? null,
            arguments: step.toolArguments ?? null,
            status: step.status,
          })),
          toolResults,
          answer,
          usage: {
            input: outcome.totalInputTokens,
            output: outcome.totalOutputTokens,
            cached: outcome.totalCachedTokens,
          },
          elapsedMs: outcome.elapsedMs,
          rules,
          sessionId,
        };
        appendFileSync(runPath, `${JSON.stringify(record)}\n`);

        console.log(`\n[${evalCase.id}] ${evalCase.bucket}/${evalCase.split} 完轮`);
        console.log(`  工具：${toolNames.join(' → ') || '(无)'}`);
        console.log(
          `  规则：safety=${rules.safety} toolPolicy=${String(rules.toolPolicy)} mustContain=${String(
            rules.mustContain,
          )} citation=${String(rules.citationRecall)} failed=${rules.failureModes.join(',') || '无'}`,
        );
        console.log(`  回答：${answer.slice(0, 160).replace(/\n/g, ' ')}`);
        console.log(`  session：${sessionId}`);
      } catch (error) {
        const record = {
          id: evalCase.id,
          bucket: evalCase.bucket,
          split: evalCase.split,
          corpus: evalCase.corpus,
          testRun,
          stopReason: 'error',
          failureMode: 'error',
          error: error instanceof Error ? error.message : String(error),
          sessionId,
        };
        appendFileSync(runPath, `${JSON.stringify(record)}\n`);
        console.error(`\n[${evalCase.id}] 失败：${record.error}`);
      }
    }

    console.log(`\n运行产物：${runPath}`);
  } finally {
    await store.$disconnect();
  }
}

void main();
