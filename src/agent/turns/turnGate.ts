import { prisma } from '@/lib/prisma';
import { createClientGeneratedId } from '@/agent/events/steps';
import { TURN_LIVENESS_TIMEOUT_MS } from '@/agent/upstream/requestWallClock';

/**
 * 抢闸结果：`ok: false` 时 `sameRequest` 说明挡住你的是**同一次发送动作**（客户端重投同一个键），
 * 调用方据此回 `duplicate_request`（前端静默忽略）还是 `session_busy`。
 */
export type SessionTurnClaim = { ok: true; token: string } | { ok: false; sameRequest: boolean };

/** 令牌里「客户端请求键」与「本次抢闸铸的尾巴」的分隔符。⚠️ 必须不在请求键的字符集（`[A-Za-z0-9_-]`）里 */
const TOKEN_SEPARATOR = '|';

/**
 * 铸令牌 = 客户端请求键（可缺）+ **本次抢闸**铸的尾巴：尾巴保证每次抢闸唯一 —— 令牌直接取请求键的话，
 * 收尾按值放闸会清掉「同一个键的更晚一次抢闸」（A 活过 TTL → B 用同一个键抢到 → A 才收尾）。
 * ⚠️ 首轮**不调** `claimSessionTurn`：令牌随建行一句写入（建行本身排他，也不必去抢还不存在的行）。
 */
export function mintSessionTurnToken(clientRequestId: string | null): string {
  const stamp = createClientGeneratedId();
  return clientRequestId ? `${clientRequestId}${TOKEN_SEPARATOR}${stamp}` : stamp;
}

/** 从令牌里取回客户端请求键；令牌里没有那一截 ⇒ null */
function clientKeyOf(token: string | null): string | null {
  const index = token?.indexOf(TOKEN_SEPARATOR) ?? -1;
  return token !== null && index !== -1 ? token.slice(0, index) : null;
}

/** 「挡住你的是同一次发送动作」的判据：抢闸失败与「主键撞车后回读那一行」两处共用同一条 */
export function isSameRequestToken(activeRequestId: string | null, clientRequestId: string | null): boolean {
  return clientRequestId !== null && clientKeyOf(activeRequestId) === clientRequestId;
}

/** 只用到会话行这一处：事务客户端 `tx` 满足它 ⇒ 抢闸与建行 / 预扣落在**同一笔**事务里 */
type SessionRowDb = Pick<typeof prisma, 'askSession'>;

/**
 * 抢会话闸（**在调用方的事务里**）：同一会话同时只许一轮在飞（双击 / 弱网重发的兜底，§P0-21）。
 * 判据是**一条条件写**而不是「先查后写」（后者在查与写之间挤进第二个请求就会双双通过）；命中 0 行则读一次
 * 持有者，判「是不是同一次发送动作」。⚠️ 只对**已存在的会话**有意义 —— 首轮那条行的令牌随 `create` 写入。
 */
export async function claimSessionTurn(
  db: SessionRowDb,
  sessionId: string,
  clientRequestId: string | null,
): Promise<SessionTurnClaim> {
  const token = mintSessionTurnToken(clientRequestId);
  const now = Date.now();
  const staleBefore = new Date(now - TURN_LIVENESS_TIMEOUT_MS); // 当前时刻的过期线

  // 两列同写同清，但 `activeSince: null` 那一支要留着 —— 只认「令牌为空」的话，「有令牌、没时间」的行
  // 会**永远抢不到**（SQL 里 `NULL < 截止时刻` 恒为假）。判据里每一列都不能漏：同一个坑在预扣层出现过
  // （漏掉 `NULL` 那一支 ⇒ 那批持有永久泄漏，见 `免费路径/03-已实施项设计稿.md` §P0-9）。
  const claimed = await db.askSession.updateMany({
    where: {
      id: sessionId,
      OR: [
        { activeRequestId: null }, // 没有令牌
        { activeSince: null }, // 有令牌但没写时间 → 异常状态，也能抢
        { activeSince: { lt: staleBefore } }, // 令牌的持有时间 < 过期线
      ],
    },
    data: { activeRequestId: token, activeSince: new Date(now) },
  });
  if (claimed.count > 0) return { ok: true, token };

  const holder = await db.askSession.findUnique({
    where: { id: sessionId },
    select: { activeRequestId: true },
  });
  return { ok: false, sameRequest: isSameRequestToken(holder?.activeRequestId ?? null, clientRequestId) };
}

/**
 * 放闸：按值条件清（持有者还是自己才清），于是「已被 TTL 判废、别人抢走了」不会误清别人的持有。
 * **尽力而为、永不抛**（调用方站在 `finally` / 错误出口上），漏掉的兜底是 TTL。
 */
export async function releaseSessionTurnQuietly(sessionId: string, token: string): Promise<void> {
  try {
    await prisma.askSession.updateMany({
      where: { id: sessionId, activeRequestId: token },
      data: { activeRequestId: null, activeSince: null },
    });
  } catch (error) {
    console.warn('[Ask Session Turn Release Failed]', {
      sessionId,
      hint: '会话闸没还上：这条会话要到 TTL（225s）过后才被下一轮惰性判废放行',
      error,
    });
  }
}
