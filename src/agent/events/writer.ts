import { prisma } from '@/lib/prisma';
import { isRetryableWrite } from '@/lib/retryableWrite';
import {
  deriveCoordinates,
  TURN_NUMBER_PENDING,
  type SessionEventData,
  type SessionEventInput,
  type SessionEventType,
} from '@/agent/events/sessionEvents';
import { assertSurfaceOp } from '@/agent/events/surfaceOpColumn';
import { Prisma } from '@/generated/prisma/client';

/** 只用到事件表这一处：事务客户端 `tx` 满足它 ⇒ 写入永远发生在**调用方**那个事务里 */
type SessionEventDb = Pick<typeof prisma, 'askSessionEvent'>;

export interface SessionEventWriteOutcome {
  /** 本次真正落库的行数 */
  accepted: number;
  /** 撞主键且**属于本会话** ⇒ 重投，原样返回它当初的 `seq`（不二次占号） */
  deduplicated: number;
  /** 主键被**别的会话**占用：不是重投、客户端无从恢复，必须让它可见（不能静默吞） */
  conflicts: number;
  seqs: Array<{ id: string; seq: number }>;
  /** `assignTurnNumber` 时 = 事务内分配的轮号，否则 `null`（调用方拿它去结算，收尾批必须同号） */
  assignedTurn: number | null;
}

export interface WriteSessionEventsOptions {
  /** 开轮批：在本事务里把轮号定为「`turn/start` 行数 + 1」，并替换批内的占位值（数必须与写同快照） */
  assignTurnNumber?: boolean;
}

/**
 * 「同一次发送动作已经着落过」（幂等键撞车）
 *
 * 用异常而不是返回值：整批必须回滚 —— 只跳过那条提问会留下一个只有 `turn/start` 的开轮批。
 */
export class DuplicateRequestError extends Error {
  constructor(sessionId: string, eventId: string) {
    super(`同一次发送动作已经着落过（sessionId=${sessionId}, eventId=${eventId}）`);
    this.name = 'DuplicateRequestError';
  }
}

/**
 * 在**调用方的事务**里分配 `seq` 并写入（重投按 `id` / `clientRequestId` 认，永不覆盖已有行）。
 * 冲突必须在新事务里重算（判据 `isRetryableEventWrite`），本函数不自带重试；硬规则见 `07` §五。
 *
 * @param db 调用方的事务客户端：本轮事实必须与它同一个提交（半个轮比没有更糟）
 */
export async function writeSessionEvents(
  db: SessionEventDb,
  sessionId: string,
  events: SessionEventInput[],
  options: WriteSessionEventsOptions = {},
): Promise<SessionEventWriteOutcome> {
  if (events.length === 0) {
    return { accepted: 0, deduplicated: 0, conflicts: 0, seqs: [], assignedTurn: null };
  }
  return runWrite(db, sessionId, events, options.assignTurnNumber === true);
}

/** 事务体：先认重投、再分配 `seq`（及开轮批的轮号）、逐条落库（两种入口共用） */
async function runWrite(
  db: SessionEventDb,
  sessionId: string,
  events: SessionEventInput[],
  assignTurnNumber: boolean,
): Promise<SessionEventWriteOutcome> {
  // 同一批重投：先把已存在的行捞出来，它们的 seq 必须原样返回
  const existingRows = await db.askSessionEvent.findMany({
    where: { sessionId, id: { in: events.map((event) => event.id) } },
    select: { id: true, seq: true },
  });
  const seqByExistingId = new Map(existingRows.map((row) => [row.id, row.seq]));

  const maxSeq =
    (
      await db.askSessionEvent.aggregate({
        where: { sessionId },
        _max: { seq: true }, // 对筛选结果取seq列最大值
      })
    )._max.seq ?? 0; // 最大值为空时，返回 0
  let nextSeq = maxSeq + 1;

  // 开轮批：轮号与 `seq` 在**同一个快照**里数出来（见 `assignTurnNumber` 的注释）
  const assignedTurn = assignTurnNumber ? (await countStartedTurns(db, sessionId)) + 1 : null;

  // 带占位轮号却不要求分配 ⇒ 会把 `turn = 0`（非法值，轮号从 1 起）写进库。
  // 在**事务内**拦住：抛出去整批回滚，不会留下一条「看似正常」的轮内行 —— 事后在调用方检查已经太晚（那时批次早提交了）。
  if (assignedTurn === null && events.some((event) => deriveCoordinates(event.data).turn === TURN_NUMBER_PENDING)) {
    throw new Error('批次带 TURN_NUMBER_PENDING 占位轮号，但没要求 assignTurnNumber：轮号会落成 0');
  }

  const outcome: SessionEventWriteOutcome = {
    accepted: 0,
    deduplicated: 0,
    conflicts: 0,
    seqs: [],
    assignedTurn,
  };

  for (const incoming of events) {
    const existingSeq = seqByExistingId.get(incoming.id);
    if (existingSeq !== undefined) {
      outcome.deduplicated += 1;
      outcome.seqs.push({ id: incoming.id, seq: existingSeq });
      continue;
    }

    // 开轮批：把占位轮号落成真实轮号。**只换占位值** —— 别的轮号原样保留（不做批量改写）
    const event =
      assignedTurn !== null && deriveCoordinates(incoming.data).turn === TURN_NUMBER_PENDING
        ? withTurn(incoming, assignedTurn)
        : incoming;

    // 派生列：`turn` / `step` **只从 `data` 来**（写入方不得独立填）
    const coordinates = deriveCoordinates(event.data);
    // 写前自证：与读侧同一个校验，形状不合法即抛（列是 `Json?`，序列化由 Prisma 做；`null` 落库要显式 DbNull）
    const surfaceOp = assertSurfaceOp(event.surfaceOp ?? null);

    try {
      await db.askSessionEvent.create({
        data: {
          id: event.id,
          sessionId,
          seq: nextSeq,
          time: new Date(event.time),
          type: event.type,
          data: JSON.stringify(event.data),
          surfaceOp: surfaceOp === null ? Prisma.DbNull : surfaceOp,
          sourceEventSeqs: event.sourceEventSeqs ? JSON.stringify(event.sourceEventSeqs) : null,
          ignorable: event.ignorable === true,
          turn: coordinates.turn,
          step: coordinates.step,
          clientRequestId: event.clientRequestId ?? null,
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const conflictFields = readUniqueTargets(error);
      // 撞 `(sessionId, seq)`：另一个写者刚占了这个号 → 抛出去，让外层用新事务重算
      if (conflictFields.includes('seq')) throw error;
      // 撞 `(sessionId, clientRequestId)`：同一次发送动作已经着落过 → 整批回滚（见 `DuplicateRequestError`）
      if (conflictFields.includes('clientRequestId')) throw new DuplicateRequestError(sessionId, event.id);

      // 撞主键 `id`：**分清洗是哪种情况**（`id` 是全局主键，不是「会话内唯一」）。
      // 判据与 `steps/route.ts` 同一条：**同行同会话 = 重投；跨会话 = 冲突**。
      const winner = await db.askSessionEvent.findUnique({
        where: { id: event.id },
        select: { seq: true, sessionId: true },
      });
      if (!winner) throw error;
      if (winner.sessionId !== sessionId) {
        outcome.conflicts += 1;
        console.warn('[Ask Session Event] 事件 ID 属于其他会话，已拒绝:', event.id);
        continue;
      }
      outcome.deduplicated += 1;
      outcome.seqs.push({ id: event.id, seq: winner.seq });
      continue;
    }

    outcome.accepted += 1;
    outcome.seqs.push({ id: event.id, seq: nextSeq });
    nextSeq += 1;
  }

  return outcome;
}

/** 把 `data` 里的占位轮号换成真值（只给开轮批用；别的轮号原样保留） */
function withTurn<T extends SessionEventType>(event: SessionEventInput<T>, turn: number): SessionEventInput<T> {
  return { ...event, data: { ...event.data, turn } as SessionEventData<T> };
}

/** 本会话已开几轮（`turn/start` 行数）：轮号只能由日志自己数，且必须与写入同快照（见 `runWrite`） */
async function countStartedTurns(db: SessionEventDb, sessionId: string): Promise<number> {
  return db.askSessionEvent.count({ where: { sessionId, type: 'turn/start' } });
}

/** 从 Prisma 的 P2002 里读出「撞了哪个唯一约束」（没有它就分不清是重投还是抢号） */
export function readUniqueTargets(error: unknown): string[] {
  const target = (error as { meta?: { target?: unknown } }).meta?.target;
  return Array.isArray(target) ? target.filter((field): field is string => typeof field === 'string') : [];
}

/**
 * 事件写的**可重试**判据（给外层事务的重试白名单用）：撞锁 / 快照冲突，以及**抢号**（`(sessionId, seq)`）。
 * ⚠️ 撞幂等键与撞主键**绝不**进来 —— 那是「同一次发送动作已经着落过」与「这个身份已被占用」，重试只会白等。
 */
export function isRetryableEventWrite(error: unknown): boolean {
  if (isRetryableWrite(error)) return true;
  return (error as { code?: string }).code === 'P2002' && readUniqueTargets(error).includes('seq');
}
