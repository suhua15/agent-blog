import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { buildSystemMessageEvent, buildTurnStartEvent, buildUserMessageEvent } from '@/agent/events/sessionEventBuilders';
import { createClientGeneratedId } from '@/agent/events/steps';
import { isRetryableEventWrite, writeSessionEvents } from '@/agent/events/writer';
import {
  parseSessionEventRows,
  TURN_NUMBER_PENDING,
  type EventSelection,
  type SessionEventInput,
} from '@/agent/events/sessionEvents';
import { TURN_CONTEXT_PLUGIN } from '@/agent/prompt/prompt';
import { reserveTurnBudgetInTransaction, type ReservationResult } from '@/agent/quota/quota';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import { ASK_SESSION_MAX_PER_USER, countUserSessions } from '@/agent/session/listSessions';
import { checkAskSessionOwnership } from '@/agent/session/access';
import { claimSessionTurn, isSameRequestToken, mintSessionTurnToken } from '@/agent/turns/turnGate';
import type { TurnReservation } from '@/agent/quota/quota';
import type { Prisma } from '@/generated/prisma/client';

// ============================================================
// **合一的开轮事务**（§M8 措施 1）：抢会话闸 → 预扣（额度 + 并发闸）→（首轮）建行 → 写开轮批，**一次提交**。
// 为什么合一：会话行是**已经分配出去的资源**，判定却在分配之后 ⇒ 被拒的轮都留一张零事件行。合一之后，
// 拒绝 = 抛 `TurnOpeningRefusal` = 整笔回滚 = **零会话行 / 零事件 / 零持有** —— 一句没有例外条款的字面条件。
// 抢闸排最前：预扣按**用户**聚合，先预扣会把同会话的重投改判成 429，而它该是 409（§P0-21）。
// 重试只在**外层**：合并后的事务是唯一重算单位，内层（抢闸 / 预扣 / 事件写）都不自带重试，白名单收窄到
// 撞锁与抢号 —— 撞幂等键与撞主键绝不重试（措施 3）。事务体只许有 DB 操作：发上游、读配置、算 token 全在外面。
// ============================================================

/** 开轮事务的入参：一轮**开始**时已知的全部信息（回答与关轮在结算批，见 `settlement.ts`） */
export interface TurnOpeningParams {
  userId: string;
  /** 调用方角色：主键撞车后回读那一行时，用**同一份**归属判定（admin 也算有权） */
  role: string;
  sessionId: string;
  /** 信封种子（服务端铸；装配侧已用它拼过线上字节，首轮随建行落库） */
  envelopeSeed: string;
  /**
   * 首轮那一支（`null` = 续聊）：要建的那一行的文章三列。
   * 判据只有这一个 —— 「要不要建行」与「要不要过会话总数上界」都从它派生，不另设布尔开关。
   */
  newSession: { articleId: string | null; articleSlug: string | null; articleTitle: string | null } | null;
  /** 会话级「最近选区」（只服务展示与检索）：首轮进 `create`，续聊进 `update`；空值不覆盖旧值 */
  sessionSelection: { quote: string | null; heading: string | null };
  /** 本轮提问的消息 ID（`createClientGeneratedId` 铸）；同时是提问事件的 `message.id` —— 界面锚轨迹用它 */
  userMessageId: string;
  /** 本轮提问的完整纯文本（无 system prompt / 无历史包装） */
  userPrompt: string;
  /** 本轮选区（**必填可空**：调用方必须显式回答「有没有选区」）；只喂界面，不进发给模型的消息 */
  userSelection: EventSelection | null;
  /** 当轮选区的**载荷原文**（未封）：线上那份由装配现封，库里只存它（§M8 问题 9；无选区即 `null`） */
  turnPayload: string | null;
  /** 装配用的那份 system prompt 正文：随开轮批落 `system/message`（只在变了时写一条，见 §4.7） */
  systemPrompt: string;
  /** 客户端铸的请求幂等键（一次发送动作一个）；缺省即不认领（脚本 / 探针行为不变） */
  clientRequestId: string | null;
  /** 本轮输入的预扣上界（字符数代理，`measureTurnInput(...).reservationChars`）—— 预扣按它扣 */
  inputReservationChars: number;
  /** 输出上限的顶 = 配置项 `answerMaxOutputTokens` */
  defaultMaxOutput: number;
  /** 本请求的配置（进门读一次的那份 —— 事务里不再读库） */
  config: FreeBudgetConfig;
  /** 本轮所属周期键（**请求发起时刻**算出的那一份，全程同值） */
  period: string;
}

/** 开轮事务的产物：发上游要的那几件（轮号 / 闸令牌 / 预扣凭据 + 输出上限） */
export interface TurnOpeningResult {
  /** 轮号（写入器在事务里分配）；收尾批必须写同一个 —— **不许**在收尾处重数 */
  turn: number;
  /** 会话闸令牌：收尾按值放闸，必须由抢闸者原样透传 */
  sessionTurnToken: string;
  /** 本轮允许的最大输出 token（预算规划结果，随请求体传给上游） */
  maxOutputTokens: number;
  /** 本轮准入时的额度预扣凭据（原样透传到收尾：驱动 `endTurn` 按 id 结清） */
  reservation: TurnReservation;
}

/** 「本轮被拒」的四类（都**没改动任何东西**）：额度 / 并发闸、会话数上界、会话闸、归属不通过 */
export type TurnOpeningRefusalPayload =
  | { kind: 'reservation'; result: ReservationResult }
  | { kind: 'session_limit' }
  | { kind: 'session_busy'; sameRequest: boolean }
  /** 401 走不到（调用方已登录），类型上照实透传判定给的 status */
  | { kind: 'session_forbidden'; status: 401 | 403 | 404; message: string };

/**
 * 「本轮被拒」：抛出去 ⇒ 事务整笔回滚（**拒绝时零写入**），由编排层翻成响应。
 * 为什么用抛而不是返回值：拒绝必须发生在抢闸**之后**（先抢闸才能把同会话的重投判成 409 而不是 429），
 * 而抢闸是写 —— 只有回滚才能让「拒绝 ⇒ 零会话行 / 零事件 / 零持有」这句字面条件成立。
 */
export class TurnOpeningRefusal extends Error {
  constructor(readonly payload: TurnOpeningRefusalPayload) {
    super(`本轮被拒：${payload.kind}`);
    this.name = 'TurnOpeningRefusal';
  }
}

/** 首轮的会话主键已被抢走（并发那一轮建出来的行）：分类只在这一处，回读与归属判定在**事务外** */
class SessionIdTakenError extends Error {
  constructor(sessionId: string) {
    super(`会话主键已被占用：${sessionId}`);
    this.name = 'SessionIdTakenError';
  }
}

/**
 * 合一地开一轮：事务成功 ⇒ 轮号 + 闸令牌 + 预扣凭据；被拒 ⇒ 抛 `TurnOpeningRefusal`（零写入）。
 * 三类冲突都在**这一处**认：抢号（可重试，交给外层）、幂等键（重投 ⇒ 409）、主键（建行撞车 ⇒ 回读那一行）。
 */
export async function openTurn(params: TurnOpeningParams): Promise<TurnOpeningResult> {
  try {
    return await runWithWriteRetry('openTurn', () => runOpeningTransaction(params), {
      attempts: 3,
      // 白名单收窄：撞锁 / 快照冲突，以及**抢号**（`(sessionId, seq)`）；撞幂等键与撞主键绝不重试
      isRetryable: isRetryableEventWrite,
    });
  } catch (error) {
    if (!(error instanceof SessionIdTakenError)) throw error;

    // 主键撞车 ⇒ 那一笔已回滚，这一行现在读得到：不是我的 ⇒ 403/404；是我的 ⇒ 409（同键重投 / 别的在飞）
    const row = await prisma.askSession.findUnique({
      where: { id: params.sessionId },
      select: { id: true, userId: true, activeRequestId: true },
    });
    const access = checkAskSessionOwnership(row, { id: params.userId, role: params.role });
    if (!access.ok) {
      throw new TurnOpeningRefusal({ kind: 'session_forbidden', status: access.status, message: access.error });
    }
    throw new TurnOpeningRefusal({
      kind: 'session_busy',
      sameRequest: isSameRequestToken(access.session.activeRequestId, params.clientRequestId),
    });
  }
}

/** 事务体：抢闸 → 预扣 →（首轮）建行 → 开轮批。顺序理由见文件头；每一步都是单行 / 聚合语句，写锁窗口很短 */
async function runOpeningTransaction(params: TurnOpeningParams): Promise<TurnOpeningResult> {
  const { userId, sessionId, clientRequestId } = params;
  const time = Date.now();

  return prisma.$transaction(
    async (tx: Prisma.TransactionClient) => {
      // ① 抢会话闸。首轮那条行由本轮建出来：令牌随 `create` 一句写入（建行本身就是排他的）
      const claim = params.newSession
        ? { ok: true as const, token: mintSessionTurnToken(clientRequestId) }
        : await claimSessionTurn(tx, sessionId, clientRequestId);
      if (!claim.ok) throw new TurnOpeningRefusal({ kind: 'session_busy', sameRequest: claim.sameRequest });

      // ② 预扣：额度准入 + 并发闸 + 插持有（判定与插入同一事务）。拒绝 ⇒ 抛 ⇒ 上面那笔抢闸一起回滚
      const reservation = await reserveTurnBudgetInTransaction(tx, {
        userId,
        period: params.period,
        inputReservationChars: params.inputReservationChars,
        defaultMaxOutput: params.defaultMaxOutput,
        config: params.config,
      });
      if (!reservation.allowed || reservation.reservationId === null) {
        throw new TurnOpeningRefusal({ kind: 'reservation', result: reservation });
      }

      // ③ 首轮：会话总数上界（与建行同一快照 ⇒ 并发首轮也不会双放行）
      if (params.newSession && (await countUserSessions(userId, tx)) >= ASK_SESSION_MAX_PER_USER) {
        throw new TurnOpeningRefusal({ kind: 'session_limit' });
      }

      // ④ 会话行：首轮建（令牌 + 信封种子随建行落库）、续聊只更新活跃时间与最近选区
      const selectionFields = {
        ...(params.sessionSelection.quote ? { quote: params.sessionSelection.quote } : {}),
        ...(params.sessionSelection.heading ? { heading: params.sessionSelection.heading } : {}),
      };
      if (params.newSession) {
        try {
          await tx.askSession.create({
            data: {
              id: sessionId,
              userId,
              ...params.newSession,
              ...selectionFields,
              // 新会话**一律** `'free'`：请求体里的 `mode` 不再被信任（自费路径已删，存量 own/mixed 行保留）
              mode: 'free',
              envelopeSeed: params.envelopeSeed,
              activeRequestId: claim.token,
              activeSince: new Date(time),
            },
          });
        } catch (error) {
          if ((error as { code?: string }).code !== 'P2002') throw error;
          throw new SessionIdTakenError(sessionId);
        }
      } else {
        await tx.askSession.update({
          where: { id: sessionId },
          data: { updatedAt: new Date(time), ...selectionFields },
        });
      }

      // ⑤ 开轮批：轮号与 `seq` 在同一事务里分配（写入器数、写入器调占位值）。撞幂等键 ⇒ 抛出去整批回滚。
      // 提示词行（变了才写）排批首 ⇒ 它的 `seq` 先于 `turn/start`（§4.7 的落点与时机）
      const outcome = await writeSessionEvents(tx, sessionId, await buildOpeningEvents(tx, params, time), {
        assignTurnNumber: true,
      });
      // 防御性收窄：写入器保证「带 flag ⇒ 一定有轮号」（占位值必被换掉，事务内已校验）⇒ 不可能为 null
      if (outcome.assignedTurn === null) throw new Error('开轮批没有带回轮号，assignTurnNumber 未生效');

      return {
        turn: outcome.assignedTurn,
        sessionTurnToken: claim.token,
        maxOutputTokens: reservation.maxOutputTokens,
        reservation: {
          reservationId: reservation.reservationId,
          reservationTokens: reservation.reservationTokens,
          inputReservationChars: reservation.inputReservationChars,
          period: params.period,
        },
      };
    },
    { timeout: 10000 },
  );
}

/**
 * 开轮批：提示词（变了才写）+ 开轮 +（有选区时）选区载荷块 + 提问（幂等键挂在提问那条）
 *
 * 提示词行排**批首**：它的 `seq` 必须先于 `turn/start`（`10-…` §4.7 的落点与时机）。
 */
async function buildOpeningEvents(
  tx: Prisma.TransactionClient,
  params: TurnOpeningParams,
  time: number,
): Promise<SessionEventInput[]> {
  // 轮号是占位的（写入器换成真值）；step 一律 0 = 本轮开步之前，本批的行不由任何一步产生（07 §3.3）
  const context = { turn: TURN_NUMBER_PENDING, step: 0, time };

  // 与同批其它行同坐标：会话级节点，不属于任何一步
  const systemEvent = await buildSystemPromptEvent(tx, params.sessionId, params.systemPrompt, time);

  const events: SessionEventInput[] = [
    ...(systemEvent ? [systemEvent] : []),
    buildTurnStartEvent({ turn: TURN_NUMBER_PENDING, time }),
    // 选区块独立成一条事件（`ask-turn-context`）：库内存**载荷原文**，线上那条由装配现封
    ...(params.turnPayload
      ? [
          buildUserMessageEvent({
            message: { role: 'user' as const, content: params.turnPayload },
            context,
            // 独立身份：它**不是**本轮 run 的锚点（锚点是下面那条提问）
            messageId: createClientGeneratedId(),
            injection: { plugin: TURN_CONTEXT_PLUGIN },
          }),
        ]
      : []),
    buildUserMessageEvent({
      message: { role: 'user' as const, content: params.userPrompt },
      context,
      messageId: params.userMessageId,
      selection: params.userSelection,
    }),
  ];

  // 幂等键只能在构造器之外加：构造器只认自己声明的入参，多给的字段被静默丢掉（`...` 也绕过 TS 检查；2026-10-12 实测踩到）
  if (params.clientRequestId) {
    const questionIndex = events.length - 1;
    events[questionIndex] = { ...events[questionIndex], clientRequestId: params.clientRequestId };
  }

  return events;
}

/**
 * 提示词行：**只在变了时写**（判据 = 库里最后一条 `system/message` 的正文，见 `10-…` §4.7）
 *
 * 会话内提示词只由 `articleTitle`（建行时快照）与信封种子（服务端铸、不变）决定 ⇒ 正常只落一条；
 * 提示词改版后本轮会再落一条，于是「哪一版在什么时候生效」在日志里可查。
 */
async function buildSystemPromptEvent(
  tx: Prisma.TransactionClient,
  sessionId: string,
  text: string,
  time: number,
): Promise<SessionEventInput<'system/message'> | null> {
  // 取**最新**那条（不是首条）：改版后写下的那条才是当前的参照物
  const latest = await tx.askSessionEvent.findFirst({
    where: { sessionId, type: 'system/message' },
    orderBy: { seq: 'desc' },
  });
  if (latest && readSystemPromptText(latest) === text) return null;

  return buildSystemMessageEvent({ text, context: { turn: TURN_NUMBER_PENDING, step: 0, time } });
}

/** 从库里那行取提示词正文；形状认不出就返回 `null`（判「变了」—— 宁可多一条，也不缺这枚头节点） */
function readSystemPromptText(row: unknown): string | null {
  // 复用写入侧的校验与时间归一（`parseSessionEventRows`），不在读侧长第二份形状解析
  const [event] = parseSessionEventRows([row]);
  const content = (event?.data as { message?: { content?: unknown } } | undefined)?.message?.content;
  if (!Array.isArray(content)) return null;

  for (const block of content) {
    const candidate = block as { type?: unknown; text?: unknown };
    if (candidate?.type === 'text' && typeof candidate.text === 'string') return candidate.text;
  }
  return null;
}
