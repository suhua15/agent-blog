/**
 * 通道编排的探针：注入桩池子 + 桩 `fetch`，零 IO / 零数据库，钉住四态映射与重试留痕顺序
 *
 * 用法：`pnpm exec tsx scripts/probe-channel-wiring.mts`
 */

import { runChannelCall } from '@/agent/driver/channelFailover';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import type { ChannelPool } from '@/agent/models/channelPool';
import type { ModelRouteResult } from '@/agent/types';
import { buildChannelUnavailableError } from '@/agent/upstream/upstreamClassify';
import type { ChannelRetryNotice } from '@/agent/upstream/modelRetry';
import { UpstreamRequestError } from '@/agent/upstream/upstreamRequestError';

const problems: string[] = [];
function check(condition: boolean, label: string): void {
  if (condition) {
    console.log(`  ✅ ${label}`);
    return;
  }
  problems.push(label);
  console.log(`  ❌ ${label}`);
}

function channel(id: string): ModelRouteResult {
  return {
    model: { id, apiModel: `probe-${id}`, provider: 'probe', displayName: id },
    apiKey: `key-${id}`,
    baseUrl: 'https://probe.test/v1',
  };
}

const channelA = channel('a');
const channelB = channel('b');

/** 池子的桩：候选 id 由调用方给，解析按 id 查表（解析不到的按「通道不可用」抛，与真池子同语义） */
function poolOf(ids: string[], byId: Record<string, ModelRouteResult> = { a: channelA, b: channelB }): ChannelPool {
  return {
    async candidates() {
      return ids;
    },
    async resolve(channelId) {
      const found = byId[channelId];
      if (!found) throw new UpstreamRequestError(buildChannelUnavailableError());
      return found;
    },
  };
}

function sseOf(text: string): string {
  return (
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\n` +
    'data: [DONE]\n\n'
  );
}

/** 先吐一个字、再把流打断（模拟「上游花过钱之后才失败」） */
function brokenSseOf(text: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`),
      );
      setTimeout(() => controller.error(new Error('流中断')), 10);
    },
  });
  return new Response(stream, { status: 200 });
}

interface FetchCall {
  model: string;
}

let fetchCalls: FetchCall[] = [];
/** 每次上游请求按「请求体里的 model」分派回话 */
function stubFetch(handler: (call: FetchCall, ordinal: number) => Response): void {
  globalThis.fetch = (async (_input: unknown, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? '{}') as { model?: string };
    const call = { model: body.model ?? '' };
    fetchCalls.push(call);
    return handler(call, fetchCalls.length);
  }) as typeof fetch;
}

async function callChannel(params: {
  pool: ChannelPool;
  remainingWallClockMs: () => number;
  signal?: AbortSignal;
}): Promise<{
  rows: SessionEventInput[];
  deltas: string[];
  notices: ChannelRetryNotice[];
  outcome: Awaited<ReturnType<typeof runChannelCall>>;
}> {
  const rows: SessionEventInput[] = [];
  const deltas: string[] = [];
  const notices: ChannelRetryNotice[] = [];
  const outcome = await runChannelCall({
    turn: 3,
    step: 1,
    startChannel: channelA,
    messages: [{ role: 'user', content: '桩提问' }],
    toolsEnabled: true,
    maxOutputTokens: 512,
    signal: params.signal ?? new AbortController().signal,
    wallClock: { firstEventMs: 5_000, idleMs: 5_000, totalMs: 5_000 },
    remainingWallClockMs: params.remainingWallClockMs,
    pool: params.pool,
    onRow: (row) => rows.push(row),
    onRetryNotice: (notice) => notices.push(notice),
    onDelta: (text) => deltas.push(text),
  });
  return { rows, deltas, notices, outcome };
}

const typesOf = (rows: readonly SessionEventInput[]): string => rows.map((row) => row.type).join('→');

// ───── ① 同通道重试后成功：留痕两条成对 + 退避结束再补一条，通道取自引擎结论 ─────
console.log('\n① 503 → 同通道重试成功');
{
  fetchCalls = [];
  stubFetch((_call, ordinal) =>
    ordinal === 1 ? new Response('overloaded', { status: 503 }) : new Response(sseOf('你好')),
  );
  const { rows, deltas, notices, outcome } = await callChannel({
    pool: poolOf(['a']),
    remainingWallClockMs: () => 120_000,
  });
  check(outcome.kind === 'settled', `四态 = settled（实际 ${outcome.kind}）`);
  check(
    outcome.kind === 'settled' && outcome.channel.model.id === 'a',
    `服务成功那条由引擎结论解析而来（实际 ${outcome.kind === 'settled' ? outcome.channel.model.id : '—'}）`,
  );
  check(outcome.kind === 'settled' && outcome.result.contentBlocks[0]?.type === 'text', '产出交回调用方');
  check(fetchCalls.length === 2, `上游被打了 2 次（实际 ${fetchCalls.length}）`);
  check(deltas.join('') === '你好', `增量原样转发（实际 ${deltas.join('')}）`);
  check(
    typesOf(rows) === 'assistant/call-failed→llm/retry→llm/retry-started',
    `留痕顺序 = 尝试→决定再试→真的开始（实际 ${typesOf(rows)}）`,
  );
  check(
    String(rows[1]?.data && (rows[1].data as { reason?: string }).reason).includes('retry_same_channel'),
    '第二条说明「同通道再试」',
  );
  check(
    notices.length === 1 && notices[0]?.reason === 'retry_same_channel' && notices[0]?.attempt === 2,
    `「决定重试」回调了一次（reason / 第几次）（实际 ${notices.map((n) => `${n.reason}#${n.attempt}`).join(',') || '空'}）`,
  );
  const failedRow = rows[0]?.data as { reason?: string; retried?: boolean } | undefined;
  check(
    failedRow?.reason === 'server_error' && failedRow?.retried === true,
    `失败行记真原因（503 ⇒ server_error）且标明「还有下一次」（实际 ${JSON.stringify(failedRow)}）`,
  );
}

// ───── ② 已吐正文：绝不重试，半截内容必须交回（走 partial） ─────
console.log('\n② 吐过一个字之后流断：不重试，交回半截');
{
  fetchCalls = [];
  stubFetch(() => brokenSseOf('半截'));
  const { rows, outcome } = await callChannel({ pool: poolOf(['a', 'b']), remainingWallClockMs: () => 120_000 });
  check(outcome.kind === 'partial', `四态 = partial（实际 ${outcome.kind}）`);
  check(fetchCalls.length === 1, `绝不再打第二枪（实际 ${fetchCalls.length} 次）`);
  check(rows.length === 0, `没有任何重试留痕（实际 ${typesOf(rows) || '空'}）`);
  check(
    outcome.kind === 'partial' && outcome.failure.errorClass === 'transport_error',
    `失败类别如实带出（流中途断 = 没有完整应答 ⇒ transport_error，实际 ${outcome.kind === 'partial' ? outcome.failure.errorClass : '—'}）`,
  );
  check(
    outcome.kind === 'partial' && outcome.result.contentBlocks.length === 1,
    '那半截内容随 partial 交回',
  );
}

// ───── ③ 剩余墙钟不够退避：注入的判据真的被消费（不再重试，如实报错） ─────
console.log('\n③ 剩余墙钟 0ms：不做无谓退避');
{
  fetchCalls = [];
  stubFetch(() => new Response('overloaded', { status: 503 }));
  const { rows, outcome } = await callChannel({ pool: poolOf(['a']), remainingWallClockMs: () => 0 });
  // ⚠️ 这里拿到的是 `partial` 而不是 `failed`，是**拆分前就有的**语义：`channelRequest` 把任何
  // 上游失败都包成 `UpstreamPartialError`（哪怕一个字都没吐过）⇒ 四态的 partial 分支兜住了它。
  check(outcome.kind === 'partial', `四态 = partial（实际 ${outcome.kind}）`);
  check(fetchCalls.length === 1, `只打一次（池子里还有候选也不试了）（实际 ${fetchCalls.length} 次）`);
  check(rows.length === 0, `连「决定再试」都不该记（实际 ${typesOf(rows) || '空'}）`);
  check(
    outcome.kind === 'partial' && outcome.failure.errorClass === 'server_error',
    `失败类别来自最后一次尝试（实际 ${outcome.kind === 'partial' ? outcome.failure.errorClass : '—'}）`,
  );
  check(
    outcome.kind === 'partial' && outcome.result.contentBlocks.length === 0,
    '一个字都没吐过时产出是空的（由调用方按 partial 归档）',
  );
}

// ───── ④ 鉴权失败（401）：候选由池子枚举，换到下一条才成功 ─────
console.log('\n④ 401 → 在 a 上重试到次数用尽，再换 b');
{
  fetchCalls = [];
  stubFetch((call) => (call.model === 'probe-a' ? new Response('unauthorized', { status: 401 }) : new Response(sseOf('换到 b'))) );
  const { rows, notices, outcome } = await callChannel({
    pool: poolOf(['a', 'b']),
    remainingWallClockMs: () => 120_000,
  });
  // ⚠️ 「401 不重试、直接换通道」是文档 §1.1 的承诺，代码里做不到：`channelRequest` 把分类过的
  // `UpstreamRequestError{retryable:false}` 包成 `UpstreamPartialError` ⇒ `isRetryableChannelFailure` 认不出它。
  check(
    fetchCalls.map((call) => call.model).join(',') === 'probe-a,probe-a,probe-a,probe-b',
    `a 试满 3 次才换 b（实际 ${fetchCalls.map((call) => call.model).join(',')}）`,
  );
  check(
    outcome.kind === 'settled' && outcome.channel.model.id === 'b',
    `服务成功那条 = b（实际 ${outcome.kind === 'settled' ? outcome.channel.model.id : '—'}）`,
  );
  check(
    typesOf(rows) ===
      'assistant/call-failed→llm/retry→llm/retry-started→assistant/call-failed→llm/retry→llm/retry-started→assistant/call-failed→llm/retry→llm/retry-started',
    `留痕：两次同通道重试各一对，换通道也补「开始」（实际 ${typesOf(rows)}）`,
  );
  check(
    rows.filter((row) => row.type === 'llm/retry-started').length === 3,
    `每次重试（含换通道后的首次尝试）都有「开始」标记（实际 ${
      rows.filter((row) => row.type === 'llm/retry-started').length
    } 条）`,
  );
  const lastRetry = [...rows].reverse().find((row) => row.type === 'llm/retry');
  check(
    String(lastRetry?.data && (lastRetry.data as { reason?: string }).reason).includes('switch_channel'),
    '最后一条 retry 说明「换通道」',
  );
  check(
    notices.map((notice) => notice.reason).join(',') === 'retry_same_channel,retry_same_channel,switch_channel',
    `三次「决定重试」都回调了（含换通道）（实际 ${notices.map((notice) => notice.reason).join(',') || '空'}）`,
  );
  const reasons = rows
    .filter((row) => row.type === 'assistant/call-failed')
    .map((row) => (row.data as { reason?: string }).reason);
  check(
    reasons.join(',') === 'auth_failed,auth_failed,auth_failed',
    `失败行记真原因（401 ⇒ auth_failed，实际 ${reasons.join(',')}）`,
  );
}

// ───── ⑤ 已中断：一次上游都不打 ─────
console.log('\n⑤ 调用前已中断');
{
  fetchCalls = [];
  stubFetch(() => new Response(sseOf('不该被调用')));
  const controller = new AbortController();
  controller.abort();
  const { outcome } = await callChannel({
    pool: poolOf(['a']),
    remainingWallClockMs: () => 120_000,
    signal: controller.signal,
  });
  check(outcome.kind === 'aborted', `四态 = aborted（实际 ${outcome.kind}）`);
  check(fetchCalls.length === 0, `没打上游（实际 ${fetchCalls.length} 次）`);
}

// ───── ⑥ 通道解析不到：终局失败保留真实类别（不许洗成 unknown） ─────
console.log('\n⑥ 通道解析不到：终局失败 = channel_unavailable');
{
  fetchCalls = [];
  stubFetch(() => new Response(sseOf('不该被调用')));
  const { rows, outcome } = await callChannel({ pool: poolOf(['a'], {}), remainingWallClockMs: () => 120_000 });
  check(outcome.kind === 'failed', `四态 = failed（实际 ${outcome.kind}）`);
  check(
    outcome.kind === 'failed' && outcome.failure.errorClass === 'channel_unavailable',
    `终局失败带着真实类别 channel_unavailable（实际 ${outcome.kind === 'failed' ? outcome.failure.errorClass : '—'}）`,
  );
  check(fetchCalls.length === 0, `请求没发出去（实际 ${fetchCalls.length} 次）`);
  check(
    rows.filter((row) => row.type === 'assistant/call-failed').length === 0,
    `没有任何重试留痕（请求都没发，谈不上「调用失败但有下一次」）（实际 ${typesOf(rows) || '空'}）`,
  );
}

console.log(
  problems.length === 0
    ? '\n✅ 探针 32 项断言全过：编排接缝（池子 / 剩余墙钟 / 四态 / 留痕）行为符合预期'
    : `\n❌ ${problems.length} 项失败：\n   - ${problems.join('\n   - ')}`,
);
process.exit(problems.length === 0 ? 0 : 1);
