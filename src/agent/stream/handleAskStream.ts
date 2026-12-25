import { NextResponse, type NextRequest } from 'next/server';
import { resolveAskActor } from '@/lib/guest/identity';
import { buildTurnSelectionPayload } from '@/agent/prompt/prompt';
import { measureTurnInput } from '@/agent/turns/usage';

import { resolveTurnSession } from '@/agent/session/auth';
import {
  extractAndValidatePrompt,
  extractArticleId,
  extractClientRequestId,
  truncateSelection,
} from '@/agent/turns/parse';
import { buildChatMessages } from '@/agent/context/chatMessages';
import { createClientGeneratedId } from '@/agent/events/steps';
import { DuplicateRequestError } from '@/agent/events/writer';
import { readFreeBudgetConfig } from '@/agent/quota/budgetSettings';
import { readGuestBudgetConfig } from '@/agent/quota/guestBudget';
import { guestDayKey, readGuestDailyUsedTokens } from '@/agent/quota/guestDailyBudget';
import { readGateSettings } from '@/lib/authLimits/gateSettings';
import { toPeriodKey } from '@/agent/quota/periodKey';
import { markQuotaExhaustedQuietly, sweepStaleReservations, type ReservationResult } from '@/agent/quota/quota';
import { consumeTurnRateLimit, sweepTurnRateWindowsQuietly } from '@/agent/turns/turnRateLimit';
import { routeTurnModel } from '@/agent/turns/turnModel';
import { openTurn, TurnOpeningRefusal, type TurnOpeningResult } from '@/agent/turns/turnOpening';
import { createServerTurnStream } from '@/agent/driver/serverTurnStream';
import { MANUAL_COMPACT_COMMAND } from '@/agent/manualCompactCommand';
import { ASK_SESSION_MAX_PER_USER } from '@/agent/session/listSessions';
import type { ModelRouteResult } from '@/agent/types';
import type { EventSelection } from '@/agent/events/sessionEvents';

// ============================================================
// 免费额度流式问答入口：HTTP 请求 → 轮次帧流 Response 的全部编排（NDJSON 编码；薄路由只做转发）。
// 时序不可调换：身份 → 请求体 → 轮速率闸 → 会话解析 → 装配 → 只读判定 → 合一开轮事务 → 发上游；
// 装配读历史、判定失败不占额度 ⇒ 两者早于开轮；抢闸靠撞唯一约束 ⇒ 开轮早于发上游。
// ============================================================

/** 「本轮没能开始」的统一文案（发上游之前的 500 出口共用）：要说明**没向模型发出请求**，并让客户端知道可重试 */
const ASK_TURN_START_FAILED = '本轮未能开始，未向模型发出请求，请重试';

export interface HandleAskStreamParams {
  request: NextRequest;
  sessionId: string;
}

export async function handleAskStream(params: HandleAskStreamParams): Promise<Response> {
  const { request, sessionId } = params;

  // 请求发起时刻：周期键锚在它上面 —— 跨周期边界那一轮的预扣 / 释放 / 扣减落在**同一行**
  // （`免费路径/01-额度与预算模型.md` §1.6）
  const requestStartMs = Date.now();

  // ① 请求体（提问空 / 超长判 400）：排在建行之前，畸形请求不留游客记录
  const body = await request.json().catch(() => ({}));
  const promptOrErr = extractAndValidatePrompt(body);
  if (promptOrErr instanceof Response) return promptOrErr;
  const userPrompt = promptOrErr;

  // ② 身份解析：登录会话优先；未登录按来源 IP 取游客身份（取不到 IP / 无密钥 / 建行闸拒绝回 401）
  const actor = await resolveAskActor(request);
  if (!actor) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }
  const user = actor;

  // ②′ 轮速率闸（P0-26）：每账号每分钟的轮数上限 —— 判在装配与预检**之前**，被限流的请求不做任何后续工作。
  // 闸值进门读一次；计数含被拒的尝试，429 带 `Retry-After` 让客户端照着等（M8 的失败态会自动上屏）
  const gateSettings = await readGateSettings();
  const turnRate = await consumeTurnRateLimit({
    userId: user.id,
    limit: gateSettings.turnsPerMinute,
  });
  if (!turnRate.allowed) {
    return NextResponse.json(
      {
        error: `问得太快了，请等 ${turnRate.retryAfterSeconds} 秒后再试`,
        code: 'rate_limited',
        retryable: true,
      },
      { status: 429, headers: { 'Retry-After': String(turnRate.retryAfterSeconds) } },
    );
  }

  // 配置只读一次（后面装配、事务与结算都取这一份）；游客用更低的那份周期上限
  const baseBudgetConfig = await readFreeBudgetConfig();
  const guestBudget = actor.kind === 'guest' ? await readGuestBudgetConfig() : null;
  const budgetConfig = guestBudget
    ? { ...baseBudgetConfig, chargedTokensPerPeriod: guestBudget.tokensPerPeriod }
    : baseBudgetConfig;
  const guestDay = guestBudget ? guestDayKey(requestStartMs) : null;

  // ②″ 全站游客日预算：到顶即拒，不做任何后续工作
  if (guestBudget && guestDay) {
    const usedToday = await readGuestDailyUsedTokens(guestDay);
    if (usedToday >= guestBudget.dailyTokens) {
      return NextResponse.json(
        { error: '今日免费体验额度已用完，请明天再来或登录', code: 'guest_daily_budget_exhausted', retryable: false },
        { status: 429 },
      );
    }
  }

  // 手动 `/compact`：两个开关都开才放行；关了就到此为止（⑥ 之前 ⇒ 不建行、不预扣、不写事件）
  const manualCompact = userPrompt === MANUAL_COMPACT_COMMAND;
  if (manualCompact && !(budgetConfig.compaction.manualEnabled && budgetConfig.compaction.summaryEnabled)) {
    return NextResponse.json(
      { error: '手动压缩已在后台关闭', code: 'compaction_disabled', retryable: false },
      { status: 409 },
    );
  }

  // 提取本轮选区（可缺省，超长截断）
  const selectionInput = truncateSelection(body);
  const userSelection: EventSelection | null = selectionInput.quote
    ? { quote: selectionInput.quote, heading: selectionInput.heading }
    : null;

  // 提取请求幂等键（P0-5）：缺省即不认领；形状非法一律 400，不静默降级（降级等于把重投放行成新的一轮）
  const clientRequestId = extractClientRequestId(body);
  if (clientRequestId instanceof Response) return clientRequestId;

  // ⚠️ 会话 id 与幂等键不许同值（§M8 措施 2）：两个都是客户端铸的 UUID，同值只可能是「一个值当两样用」
  if (clientRequestId !== null && clientRequestId === sessionId) {
    return NextResponse.json(
      { error: '会话 id 与请求键不能是同一个值', code: 'invalid_session_id', retryable: false },
      { status: 400 },
    );
  }

  // ③ 会话身份：行存在 ⇒ 续聊（照常归属判定）；行不存在 ⇒ 首轮（本请求要建它，id 必须是严格 UUID）
  const resolution = await resolveTurnSession({
    userId: user.id,
    role: user.role,
    sessionId,
    // 文章关联按 **id**（slug 是对外的页面地址、唯一但可变，只在 URL 里用）
    articleId: extractArticleId(body),
  });
  if (resolution instanceof Response) return resolution;

  // 信封种子与文章标题：首轮那份来自解析（种子服务端刚铸、随建行落库），续聊那条来自行本身
  const envelopeSeed = resolution.kind === 'first' ? resolution.envelopeSeed : resolution.session.envelopeSeed;
  const articleTitle = resolution.kind === 'first' ? resolution.articleTitle : resolution.session.articleTitle;
  const articleId = resolution.kind === 'first' ? resolution.articleId : resolution.session.articleId;

  // 当轮选区的**载荷**（不封）：装配侧现封、写库侧存原文（§M8 问题 9）
  const turnPayload = buildTurnSelectionPayload({
    quote: selectionInput.quote ?? undefined,
    heading: selectionInput.heading ?? undefined,
  });

  // ④ 装配上下文：system + 全部历史 + 当轮。必须在 ⑥ 之前 —— 输入上界要算**整个** chatMessages
  // 种子与装配同一个（首轮 / 续聊都一样）：它决定信封令牌，也决定历史回放的字节
  const assemblySession = { id: sessionId, articleTitle, articleId, envelopeSeed };
  const { messages: loopMessages, systemPrompt } = await buildChatMessages(assemblySession, userPrompt, turnPayload);

  // 周期键与两个估算在这里落地（配置在请求体解析后就已读过一次）
  const period = toPeriodKey(requestStartMs, budgetConfig.periodLength);

  // 一次测量两种口径：字符上界用于额度预扣，典型 token 用于空间判定与结算兜底
  const inputMeasure = measureTurnInput(loopMessages, budgetConfig.costModel);
  const inputReservationChars = inputMeasure.reservationChars;
  const fallbackInputTokens = inputMeasure.typicalTokens;

  // ⑤ 只读判定（模型路由 + 单会话上下文）：**不写任何东西** ⇒ 这一步失败时既没有持有、也没有闸要还
  let routing: ModelRouteResult;
  try {
    const routed = await routeTurnModel({
      fallbackInputTokens,
      config: budgetConfig,
      // 会话钉住的通道（续聊才有）：仍可用就用它，否则静默回正常路由
      pinnedModelId: resolution.kind === 'continue' ? resolution.session.pinnedModelId : null,
    });
    if (routed instanceof Response) return routed;
    routing = routed;
  } catch (error) {
    // 抛 = DB 读不进去：**自己收口成机读响应**（抛出去 Next 给的是 HTML 错误页，客户端连「能不能重试」都读不到）
    console.error('[Ask Turn Preflight Failed]', { userId: user.id, sessionId, error });
    return NextResponse.json(
      { error: ASK_TURN_START_FAILED, code: 'turn_open_failed', retryable: true },
      { status: 500 },
    );
  }

  // ⑥ 合一的开轮事务（§M8 措施 1）：抢会话闸 → 预扣 →（首轮）建行 → 开轮批，**一次提交**。
  // 被拒或失败 ⇒ 那笔事务整笔回滚 ⇒ **零会话行 / 零事件 / 零持有** ⇒ 这条路上**禁止**调用任何释放（措施 6）。
  const userMessageId = createClientGeneratedId();
  let opened: TurnOpeningResult;
  try {
    opened = await openTurn({
      userId: user.id,
      role: user.role,
      sessionId,
      envelopeSeed,
      // 首轮与续聊的唯一分岔：这一项非空就是首轮（建行 + 过会话总数上界）
      newSession:
        resolution.kind === 'first'
          ? {
              articleId: resolution.articleId,
              articleSlug: resolution.articleSlug,
              articleTitle: resolution.articleTitle,
            }
          : null,
      sessionSelection: { quote: selectionInput.quote, heading: selectionInput.heading },
      userMessageId,
      userPrompt,
      userSelection,
      turnPayload,
      // 装配用的那份提示词正文：随开轮批落 `system/message`（只在变了时写一条，见 `turnOpening.ts`）
      systemPrompt,
      clientRequestId,
      inputReservationChars,
      defaultMaxOutput: budgetConfig.answerMaxOutputTokens,
      config: budgetConfig,
      period,
    });
  } catch (error) {
    return openTurnFailureResponse(error, { userId: user.id, sessionId, period });
  }

  // ⑦ 清扫陈旧持有：**排在提交之后**（它是写 —— 排进判定序列就给「拒绝时零写入」长出例外条款，措施 5）。
  // 不 await：它只是整理、永不抛，谁也不该等它
  void sweepStaleReservations(user.id);

  // 同一处顺手清 `RateWindow` 的过期窗口行（P0-26 起问答是这张表的主写入方 —— 谁写得多谁顺手清）
  sweepTurnRateWindowsQuietly(requestStartMs);

  // ⑧ 建SSE流，在里面建服务端循环：驱动八方法 + 事件行 + 帧桥（上游 fetch / SSE / 每步结算全在 `agent/driver/` 里）
  const stream = createServerTurnStream({
    sessionId,
    userId: user.id,
    // 轮号由开轮事务分配后透传：收尾批必须写同一个（不许在这里重数 —— 那是第二个快照）
    turn: opened.turn,
    channel: routing,
    pinnedModelId: resolution.kind === 'continue' ? resolution.session.pinnedModelId : null,
    messages: loopMessages,
    envelopeSeed,
    manualCompact,
    selection: { quote: selectionInput.quote, heading: selectionInput.heading },
    // 首轮那份来自请求体，续聊取行上的文章关联（`read_current_article_section` 要靠它才知道读哪一篇）
    article: { articleId },
    articleTitle,
    config: budgetConfig,
    period,
    guestDayKey: guestDay,
    fallbackInputTokens,
    reservation: opened.reservation,
    sessionTurnToken: opened.sessionTurnToken,
    requestSignal: request.signal,
  });

  // ⑨ 轮次帧流响应（NDJSON 编码；客户端按帧类型分流 meta / delta / usage / quota / done / error）
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * 开轮事务失败的两种出口（**都禁止调用释放** —— 被拒与失败都意味着那笔事务整笔回滚 = 零状态）
 * - 被拒：额度 / 并发闸 ⇒ 429 / 503；会话数上界 ⇒ 429；会话闸 ⇒ 409；归属不通过 ⇒ 403 / 404
 * - 其余（撞 seq 重试耗尽 / SQLITE_BUSY / DB 层错）⇒ 500 + `turn_open_failed`（那个请求键没被占用，可重试）
 */
async function openTurnFailureResponse(
  error: unknown,
  context: { userId: string; sessionId: string; period: string },
): Promise<Response> {
  if (error instanceof TurnOpeningRefusal) {
    const payload = error.payload;

    if (payload.kind === 'reservation') {
      // ⚠️「台账耗尽」这个标记是**账本**自己的状态（不是本轮的），所以在事务外尽力而为地补一次：
      //    留在事务里就得让它跟着拒绝一起提交，那样「拒绝 ⇒ 整笔回滚」就不是字面条件了
      await markQuotaExhaustedQuietly(context.userId, context.period, payload.result.reason);
      return reservationRefusalResponse(payload.result);
    }

    if (payload.kind === 'session_limit') {
      return NextResponse.json(
        {
          error: `会话数量已达上限（${ASK_SESSION_MAX_PER_USER} 条），请先删除一些旧对话`,
          code: 'session_limit_reached',
          retryable: false,
        },
        { status: 429 },
      );
    }

    if (payload.kind === 'session_forbidden') {
      return NextResponse.json({ error: payload.message }, { status: payload.status });
    }

    // 会话闸：同一次发送动作的重投 ⇒ `duplicate_request`（前端撤掉本地那一对并回灌）；
    // 另一轮在飞 ⇒ `session_busy`（库里零写入 ⇒ 同键重投安全，前端挂失败态让用户重试）
    return payload.sameRequest
      ? NextResponse.json(
          { error: '这一条提问正在处理中', code: 'duplicate_request', retryable: false },
          { status: 409 },
        )
      : NextResponse.json(
          { error: '上一轮问答尚未结束，请稍候再试', code: 'session_busy', retryable: true },
          { status: 409 },
        );
  }

  // 撞幂等键：同一次发送动作已经着落过 —— **不是失败**（真实那一轮就在同一屏上流式），所以 `retryable: false`
  if (error instanceof DuplicateRequestError) {
    return NextResponse.json(
      { error: '这一条提问正在处理中', code: 'duplicate_request', retryable: false },
      { status: 409 },
    );
  }

  // 意外失败（撞 seq 重试耗尽 / SQLITE_BUSY / DB 层错）：自己回机器码 JSON，不 `throw` ——
  // 抛出去 Next 给的是 HTML 错误页，客户端 `JSON.parse` 失败就拿不到「点重试」要用的 `code`。
  // ⚠️ 那句 `console.error` 不能删：**接管响应就等于接管记账**，删了就是把响亮的失败变安静。
  console.error('[Ask Turn Opening Failed]', { ...context, error });
  // 事务没提交 ⇒ 那个请求键没被占用 ⇒ 允许客户端**用同一个键**重试（P0-5 的规则）
  return NextResponse.json(
    { error: ASK_TURN_START_FAILED, code: 'turn_open_failed', retryable: true },
    { status: 500 },
  );
}

/** 预扣被拒（额度 / 并发闸）⇒ 429 / 503：文案与 code 在这里定，前端据此决定要不要 `markExhausted()` */
function reservationRefusalResponse(result: ReservationResult): Response {
  const reason = result.reason;
  const message =
    reason === 'quota_exhausted'
      ? '问答额度已用尽，请等待下一周期重置'
      : reason === 'reservation_in_flight'
        ? '上一轮问答尚未结束，请稍候再试'
        : reason === 'user_concurrency'
          ? '同时进行的问答太多，等上一轮结束后再问'
          : reason === 'global_busy'
            ? '当前问答比较拥挤，请稍后重试'
            : reason === 'insufficient_for_request'
              ? '本轮会话的输入较大，剩余额度放不下这次请求；开个新会话通常可以继续使用剩余额度'
              : '剩余额度不足以完成这一轮问答，请等待下一周期重置';

  // 「被在途持有挡住」「输入放不下」必须与「台账耗尽」用不同的 code：
  // 前端对 quota_exhausted 会调 markExhausted()，那会把一个还有额度的用户
  // 永久置为「已用尽」并挡住发送 —— 并发那两码与 insufficient_for_request 同理（更不该锁）。
  const code =
    reason === 'reservation_in_flight' ||
    reason === 'user_concurrency' ||
    reason === 'global_busy' ||
    reason === 'insufficient_for_request'
      ? reason
      : 'quota_exhausted';

  return NextResponse.json(
    {
      error: message,
      code,
      reason,
      availableTokens: result.availableTokens,
      remainingTokens: result.remainingTokens,
      // 重发同一个会话没用：输入上界已经放不下，换新会话才可能放下
      ...(reason === 'insufficient_for_request' ? { retryable: false } : {}),
    },
    // 全站拥挤是**站点侧**的事、与这位用户无关 ⇒ 503 + Retry-After（客户端可以等一会儿再来）；
    // 其余都是这位用户自己的状态 ⇒ 429。
    reason === 'global_busy' ? { status: 503, headers: { 'Retry-After': '5' } } : { status: 429 },
  );
}
