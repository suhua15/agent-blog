import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { createClientGeneratedId } from '@/agent/events/steps';
import { checkAskSessionOwnership } from '@/agent/session/access';
import type { SessionAuthResult } from '@/agent/types';

/**
 * 客户端铸的会话身份形状：**严格 UUID**（M8 合一后身份由客户端先有）
 *
 * ⚠️ 它只用来挡**建行**：不存在的 id 必须过这条校验才可能长出会话行（否则谁都能拿任意字符串当主键建行）；
 * 老会话（cuid 主键）仍可续聊 —— 见 `resolveTurnSession` 的分支顺序。
 */
export const CLIENT_SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 会话行的读取白名单。⚠️ `envelopeSeed` 只给服务端装配用，**谁把它序列化给客户端都是漏洞** */
const SESSION_AUTH_SELECT = {
  id: true,
  userId: true,
  articleTitle: true,
  // ⚠️ **不取正文**（2026-10-11）：服务端不再读 `Article.content` —— 章节名由客户端浮钮给，
  // 正文片段不再预注入（改由工具按需读）。它是「harness 不碰正文」这条线的最后一点残留。
  mode: true,
  envelopeSeed: true,
  /** 会话钉住的通道（`AskFreeModel.id`）：只读判定用它优先路由（见 `turnModel.ts`），不下发 */
  pinnedModelId: true,
  /** 文章关联：读「本页小节」的工具要它（`articleId` 优先，slug 是兜底） */
  articleId: true,
  articleSlug: true,
} as const;

type SessionAuthRow = {
  id: string;
  userId: string;
  articleTitle: string | null;
  mode: string;
  envelopeSeed: string;
  pinnedModelId: string | null;
  articleId: string | null;
  articleSlug: string | null;
};

function toSessionAuthResult(row: SessionAuthRow): SessionAuthResult {
  return {
    id: row.id,
    userId: row.userId,
    articleTitle: row.articleTitle,
    mode: row.mode,
    envelopeSeed: row.envelopeSeed,
    pinnedModelId: row.pinnedModelId,
    articleId: row.articleId,
    articleSlug: row.articleSlug,
  };
}

/**
 * 会话鉴权：本处取数（要额外列）+ 借用公共的归属判定。失败语义由 `checkAskSessionOwnership` 定义
 *（不存在 → 404；非所有者且非 admin → 403），这里只把它给的 `Response` 透出去 —— 与其余 ask 端点同一份规则。
 * ⚠️ 只对**已存在**的行用：首轮那条会话要建出来，走 `resolveTurnSession`。
 */
export async function validateSessionAuth(
  userId: string,
  role: string,
  sessionId: string,
): Promise<{ session: SessionAuthResult } | Response> {
  const row = await prisma.askSession.findUnique({ where: { id: sessionId }, select: SESSION_AUTH_SELECT });
  const access = checkAskSessionOwnership(row, { id: userId, role });
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  return { session: toSessionAuthResult(access.session) };
}

/** 本轮要接的会话：首轮（行还不存在，本请求要建它）或续聊（行已存在，照常归属判定） */
export type TurnSessionResolution =
  | {
      kind: 'first';
      /** 首轮建行要落的文章三列（按请求体给的 `articleId` 点查那一行；查不到即全 null） */
      articleId: string | null;
      articleSlug: string | null;
      articleTitle: string | null;
      /** 服务端铸的信封种子：装配要早于建行，所以铸在这里、写随建行（§M8 措施 2） */
      envelopeSeed: string;
    }
  | { kind: 'continue'; session: SessionAuthResult };

/**
 * 解析本轮要接的会话 —— 首轮与续聊在这里分流（M8 措施 1 的第一步）。合一后身份由客户端铸：首轮请求打过来时
 * 那条会话行**还不存在**，由本请求的事务建出来 ⇒「不存在」不再是失败而是「首轮」这一支，只有形状非法才 400。
 * ⚠️ 分支顺序要紧：先查行、再判形状 —— 反过来，老会话（cuid 主键）会被自己的形状校验挡在门外。
 */
export async function resolveTurnSession(params: {
  userId: string;
  role: string;
  sessionId: string;
  articleId: string | null;
}): Promise<TurnSessionResolution | Response> {
  const { userId, role, sessionId, articleId } = params;

  const row = await prisma.askSession.findUnique({ where: { id: sessionId }, select: SESSION_AUTH_SELECT });
  if (row) {
    const access = checkAskSessionOwnership(row, { id: userId, role });
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }
    return { kind: 'continue', session: toSessionAuthResult(access.session) };
  }

  if (!CLIENT_SESSION_ID_PATTERN.test(sessionId)) {
    return NextResponse.json(
      { error: '会话 id 形状非法', code: 'invalid_session_id', retryable: false },
      { status: 400 },
    );
  }

  // 首轮：按**主键**点查那一篇文章，三列一律**从行里取** —— 客户端只报 id，slug 是对外的页面地址
  //（唯一但可变），不该由它写进库；文章查不到 ⇒ 三列全 null，不拦
  const article = articleId
    ? await prisma.article.findUnique({ where: { id: articleId }, select: { id: true, slug: true, title: true } })
    : null;

  return {
    kind: 'first',
    articleId: article?.id ?? null,
    articleSlug: article?.slug ?? null,
    articleTitle: article?.title ?? null,
    envelopeSeed: createClientGeneratedId(),
  };
}
