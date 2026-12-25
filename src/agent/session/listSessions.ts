import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { projectSession, type SessionProjection } from '@/agent/events/sessionProjection';
import { deriveOutcome, type TurnOutcome } from '@/agent/events/turnOutcome';
import { parseSessionEventRows } from '@/agent/events/sessionEvents';
import { SESSION_EVENT_ROW_SELECT } from '@/agent/session/readModels';

/** 列表接口的每页条数（页码器的粒度）：两处客户端共用，不各自写一个数 */
export const ASK_SESSION_PAGE_SIZE = 10;

/** 每账号会话总数上限：只挡**建新会话**，不挡已有会话里的追问、也不挡读。
 *  ⚠️ 判定落在**开轮事务**里（首轮那一支），与建行同一快照。 */
export const ASK_SESSION_MAX_PER_USER = 500;

/** 服务端搜索命中面里的事件类型：提问与回答的正文（提示行是我们的文案，不算用户内容） */
const SEARCHABLE_EVENT_TYPES = ['user/message', 'assistant/message'] as const;

/** 单页条数的合法区间（越界一律夹到区间内，不报错 —— 它只是分页粒度，不是数据） */
const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 50;

/** 列表项：两处客户端直接消费的形状 */
export interface SessionListItem {
  id: string;
  title: string;
  articleSlug: string | null;
  articleTitle: string | null;
  quote: string | null;
  heading: string | null;
  mode: string;
  totalTokens: number;
  createdAt: Date;
  updatedAt: Date;
  lastMessage: SessionLastMessage | null;
}

/** 列表项里的「最后一条」预览（提示行也要算，见 `buildLastMessage`） */
export interface SessionLastMessage {
  id: string;
  role: string;
  content: string;
  createdAt: Date;
  outcome: TurnOutcome | null;
  errorCode: string | null;
}

/** 一页结果（含页码器要的全部数字） */
export interface SessionListPage {
  sessions: SessionListItem[];
  pageNum: number;
  pageSize: number;
  /** 符合当前筛选的总条数：页码器拿它显示「共 X 条」，也拿它当「总数变了」的判据 */
  total: number;
  totalPages: number;
}

/**
 * 按页码取一个用户的会话列表（**按创建时间倒序**），并带上页码器要的总数。
 * 【为什么排序键用创建时间】活跃时间每问一句就变 ⇒ 行会在已翻过的范围里进进出出（页内容重叠/错位）；
 * 创建时间不可变 ⇒ 位移只来自新增与删除，而这两类各有一条客户端纪律。搜索在服务端：本地过滤会静默漏。
 */
export async function listUserSessions(params: {
  userId: string;
  articleId?: string | null;
  query?: string | null;
  pageNum?: number;
  pageSize?: number;
}): Promise<SessionListPage> {
  const { userId, articleId, query } = params;
  const pageNum = clampPageNum(params.pageNum);
  const pageSize = clampPageSize(params.pageSize);
  const search = query?.trim();

  // 总数与取页必须**同一份判据**（各写一份就会长出「总数与页里对不上」这种安静的错误）
  // ⚠️ 过滤键收 **`articleId`**（不收 slug —— 那是对外的**页面地址**，唯一但**可变**，只在 URL 里用）；
  //    给一个不存在的 id 时天然是空页（**不会**退化成「不过滤」）
  const where: Prisma.AskSessionWhereInput = {
    userId,
    ...(articleId ? { articleId } : {}),
    ...(search
      ? {
          OR: [
            { articleTitle: { contains: search } },
            { heading: { contains: search } },
            { quote: { contains: search } },
            // 事件 `data` 是 JSON 字符串，正文就在里面 ⇒ 对它的 LIKE 就是「搜提问与回答」
            { events: { some: { type: { in: [...SEARCHABLE_EVENT_TYPES] }, data: { contains: search } } } },
          ],
        }
      : {}),
  };

  // 同一个事务里数总数与取页：两者永远来自**同一快照**，否则「共 X 条」会与页内容自相矛盾
  const [total, rows] = await prisma.$transaction([
    prisma.askSession.count({ where }),
    prisma.askSession.findMany({
      where,
      // `createdAt` 会撞（同一毫秒批量插入）⇒ 必须带 `id` 兜底，否则跨页会重复或漏
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (pageNum - 1) * pageSize,
      take: pageSize,
      select: { id: true, articleSlug: true, articleTitle: true, quote: true, heading: true, mode: true, createdAt: true, updatedAt: true },
    }),
  ]);

  return {
    sessions: await formatSessions(rows),
    pageNum,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  };
}

/** 只用到会话行这一处：事务客户端 `tx` 满足它 ⇒ 上界判定与建行落在同一笔事务里 */
type SessionCountDb = Pick<typeof prisma, 'askSession'>;

/**
 * 建新会话之前的容量判定：总数由调用方与 `ASK_SESSION_MAX_PER_USER` 比（在开轮事务里比，见那个常量）。
 * ⚠️ 只数**总数** —— 「零事件行」不再是需要单独算的一类（M8 合一后不存在零事件行：建行与开轮批同一笔事务）。
 */
export async function countUserSessions(userId: string, db: SessionCountDb = prisma): Promise<number> {
  return db.askSession.count({ where: { userId } });
}

/** 页码从 1 起；不是有限数就当 1（越界不报错：它只是位置，不是数据） */
function clampPageNum(requested: number | undefined): number {
  if (!requested || !Number.isFinite(requested)) return 1;
  return Math.max(1, Math.floor(requested));
}

/** 页大小：缺省 / 非正数 / 非数字 ⇒ 用默认值，其余夹到 1~50（越界不报错：它只是分页粒度） */
function clampPageSize(requested: number | undefined): number {
  if (!requested || !Number.isFinite(requested)) return ASK_SESSION_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.floor(requested)));
}

/** 整页一起取事件再按会话分组：每页一次往返（事件行小，`sessionId` 与 `seq` 都有索引） */
async function formatSessions(
  sessions: Array<{
    id: string;
    articleSlug: string | null;
    articleTitle: string | null;
    quote: string | null;
    heading: string | null;
    mode: string;
    createdAt: Date;
    updatedAt: Date;
  }>,
): Promise<SessionListItem[]> {
  if (sessions.length === 0) return [];

  const rows = await prisma.askSessionEvent.findMany({
    where: { sessionId: { in: sessions.map((session) => session.id) } },
    orderBy: { seq: 'asc' },
    // 字段白名单与单会话读端点**同一份**，另加 `sessionId`（列表要按会话分组）
    select: { ...SESSION_EVENT_ROW_SELECT, sessionId: true },
  });

  const rowsBySession: Record<string, unknown[]> = {};
  for (const row of rows) {
    (rowsBySession[row.sessionId] ??= []).push(row);
  }

  return sessions.map((session) => {
    const projection = projectSession(parseSessionEventRows(rowsBySession[session.id] ?? []));

    // 智能标题：第一条提问 → 划词小节 → 引用文本 → 兜底
    const firstQuestion = projection.turns.find((turn) => turn.question)?.question.trim() ?? '';
    const title =
      firstQuestion.slice(0, 24) ||
      (session.heading ? `§ ${session.heading}` : session.quote ? session.quote.trim().slice(0, 24) : '问答会话');

    return {
      id: session.id,
      title,
      articleSlug: session.articleSlug,
      articleTitle: session.articleTitle,
      quote: session.quote,
      heading: session.heading,
      mode: session.mode,
      totalTokens: projection.usage.totalTokens,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      lastMessage: buildLastMessage(projection),
    };
  });
}

/**
 * 列表预览用的「最后一条」（与从前同义：**用户看到的最后一条**）
 *
 * 三种候选：那条系统提示、本轮的最终回答、或本轮的提问（回答还没落库）。⚠️ 提示行也要算进来 ——
 * 只看轮会漏掉「最后一屏其实是一条提示」这种情况。
 */
function buildLastMessage(projection: SessionProjection): SessionLastMessage | null {
  const candidates: Array<{ at: number; value: SessionLastMessage }> = [];

  const lastNotice = projection.notices.at(-1);
  if (lastNotice) {
    candidates.push({
      at: lastNotice.time,
      value: {
        id: lastNotice.id,
        role: 'system',
        content: lastNotice.text,
        createdAt: new Date(lastNotice.time),
        outcome: null,
        errorCode: null,
      },
    });
  }

  const lastTurn = projection.turns.at(-1);
  if (lastTurn?.answer) {
    const at = lastTurn.finishedAt ?? lastTurn.startedAt;
    candidates.push({
      at,
      value: {
        id: lastTurn.answerMessageId ?? `turn-${lastTurn.turn}`,
        role: 'assistant',
        content: lastTurn.answer,
        createdAt: new Date(at),
        outcome: deriveOutcome(lastTurn.reason),
        errorCode: lastTurn.errorCode,
      },
    });
  } else if (lastTurn?.question) {
    candidates.push({
      at: lastTurn.startedAt,
      value: {
        id: lastTurn.questionMessageId ?? `turn-${lastTurn.turn}`,
        role: 'user',
        content: lastTurn.question,
        createdAt: new Date(lastTurn.startedAt),
        outcome: null,
        errorCode: null,
      },
    });
  }

  return candidates.sort((left, right) => left.at - right.at).at(-1)?.value ?? null;
}
