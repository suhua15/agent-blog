import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

/**
 * 会话访问判定（**服务端路由共用的一份实现**）
 *
 * 【为什么抽出来】「登录了吗 / 这个会话存在吗 / 是不是他的（或 admin）」这三问，
 * 原先在 7 个 ask 端点里各写了一遍（事件读写、轨迹读、会话详情读、删除、消息流、工具执行）。
 * 各写一份的代价不是行数，而是**分叉**：某次改动漏掉一条，轨迹或消息就泄漏到别人的会话里，
 * 而分叉**不报错**。文档与注释里那几句「鉴权口径与 `/sessions/[id]/steps` 逐字一致」，
 * 正是人工一致性守不住的自白 —— 这里把它换成**结构上的一致**。
 *
 * 【边界（与 `lib/agent/server/` 其余模块相同）】可以 import prisma，**不碰 `next/server`**：
 * 判定只回 `{ status, error }` 数据，由路由拼 `NextResponse`。于是它既服务路由，
 * 也能被将来的服务端内部调用方复用。
 *
 * 【为什么分成三个入口】要额外列（文章正文、模式、富字段）的调用方**已经查过一次表**，
 * 再查一次是白花一次往返，所以取数与判定分开：
 * ① 登录 + 取会话 + 判定（大多数端点）；
 * ② 已取过登录用户、还要用 `user.id` 做别的事；
 * ③ 已自行取过会话行、只借**同一个判定**（泛型把该行窄化后原样交回）。
 */
export interface AskSessionActor {
  id: string;
  role: string;
}

/** 判定所需的最小会话行（`select: { id: true, userId: true }` 的形状） */
export interface AskSessionIdentity {
  id: string;
  userId: string;
}

/**
 * 失败分支的 `status` 与 `error` 是本模块的**契约**（不是顺手带的信息）：路由原样透出，
 * 于是「401 说什么、404 说什么、403 说什么」也只剩一处定义。
 */
export interface AskSessionAccessFailure {
  ok: false;
  status: 401 | 403 | 404;
  error: string;
}

export interface AskSessionAccessOptions {
  /**
   * 403 的文案（默认「无权操作此会话」）
   *
   * 各端点的动作不同（查看 / 删除），文案跟着动作才不误导；因此保留可覆盖，
   * 而不是把既有的几种说法强行统一掉。
   */
  forbiddenMessage?: string;
}

/** ① 登录 + 取会话 + 判定（不需要登录用户本身的调用方用这个） */
export async function resolveAskSessionAccess(
  sessionId: string,
  options: AskSessionAccessOptions = {},
): Promise<{ ok: true; session: AskSessionIdentity } | AskSessionAccessFailure> {
  const user = await getSessionUser();
  if (!user) {
    return { ok: false, status: 401, error: '请先登录' };
  }
  return resolveAskSessionAccessForUser(sessionId, user, options);
}

/**
 * ② 调用方**已取过登录用户**（还要拿 `user.id` 计数 / 归属）时：仍走同一份取数 + 判定
 *
 * 这里的失败分支不会是 401（调用方自己已经挡在登录前面了）。
 */
export async function resolveAskSessionAccessForUser(
  sessionId: string,
  actor: AskSessionActor,
  options: AskSessionAccessOptions = {},
): Promise<{ ok: true; session: AskSessionIdentity } | AskSessionAccessFailure> {
  const session = await prisma.askSession.findUnique({
    where: { id: sessionId },
    select: { id: true, userId: true },
  });
  return checkAskSessionOwnership(session, actor, options);
}

/**
 * ③ 调用方**已自行取过会话行**（要额外列）时：只做判定
 *
 * 泛型只为把调用方那一行的类型带回来：判定通过时 `session` 必然非空且就是它传进来的那一行，
 * 于是调用方不必再写一次 `if (!session)` 去迎合类型检查（那种死分支迟早被后人当成真分支改坏）。
 */
export function checkAskSessionOwnership<TSession extends { userId: string }>(
  session: TSession | null,
  actor: AskSessionActor,
  options: AskSessionAccessOptions = {},
): { ok: true; session: TSession } | AskSessionAccessFailure {
  if (!session) {
    return { ok: false, status: 404, error: '会话不存在或已删除' };
  }
  if (session.userId !== actor.id && actor.role !== 'admin') {
    return { ok: false, status: 403, error: options.forbiddenMessage ?? '无权操作此会话' };
  }
  return { ok: true, session };
}
