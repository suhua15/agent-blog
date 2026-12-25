import { prisma } from '@/lib/prisma';
import { calculateModelCostMicro } from '@/agent/upstream/pricing';
import { getPricingTable } from '@/agent/upstream/pricingStore';
import type { LoopMessage } from '@/agent/loop/agentLoop';
import {
  projectMessages,
  toLoopMessages,
  type ProjectedTurn,
  type SessionProjection,
} from '@/agent/events/sessionProjection';
import { deriveOutcome } from '@/agent/events/turnOutcome';
import { AGENT_STEP_LIMITS } from '@/agent/events/steps';
import { formatTurnBlockedText } from '@/agent/events/sessionEventBuilders';
import { parseSessionEventRows, type SessionEvent } from '@/agent/events/sessionEvents';

/**
 * 服务端读模型的**唯一装配处**（投影 → 各种消费方要的形状）
 *
 * 【为什么单独一个模块】三个服务端消费方要同一份事实：
 * 1. 面向用户的会话详情（`/api/ask/sessions/[id]`）；
 * 2. 管理员只读审计（`/api/admin/ask/sessions/[id]`）；
 * 3. 免费路径的历史装配（`/api/ask/sessions/[id]/stream` 经 `agent/context/chatMessages.ts`
 *    的 `buildChatMessages` 调 `loadServerHistoryMessages`，在服务端直接查库）。
 *
 * 各写一份就会长出三处翻译，而「同一事实两套翻译」正是这次重做要消灭的东西 ——
 * 所以这里只放**公共的取数 + 投影 + 成本注解 + 后台审计的行形状映射**。
 */

/**
 * 事件行的**字段白名单**（服务端读取的唯一定义处）
 *
 * 【为什么读取侧还要再声明一遍】写入侧已经白名单过一次，两端各自声明一遍，
 * 将来给表加列时「新列要不要给前端」会在这里被迫回答一次，而不是默默漏出去。
 *
 * 【为什么必须是常量】原先 4 处取数各抄一遍（事件读端点、轨迹读端点、会话详情、后台审计），
 * 抄漏一行就是「某个端点少了 `ignorable`」这种只在特定前端路径上才显形的 bug。
 */
export const SESSION_EVENT_ROW_SELECT = {
  id: true,
  seq: true,
  time: true,
  type: true,
  data: true,
  surfaceOp: true,
  sourceEventSeqs: true,
  ignorable: true,
  turn: true,
  step: true,
} as const;

/**
 * 库里一行 `AskSessionEvent` 的**原样形状**（即上面白名单选出来的那几列）
 *
 * 与线上事件形状（`SessionEvent`）的差别只有两处：`time` 是 `Date`（线上是毫秒整数）、
 * `data` 是 JSON 字符串（线上要解析成对象）。这两处的折算由 `parseSessionEventRows` 统一做，
 * 所以调用方不必各自 `{ ...row, time: row.time.getTime() }`。
 */
export interface SessionEventRowRecord {
  id: string;
  seq: number;
  /** 事件真实发生时刻（库里是 `DateTime`） */
  time: Date;
  /** 事件类型；不认识的值由读方按 `ignorable` 决定（类型收敛在解析层，不在这里） */
  type: string;
  /** 事件内容（JSON 字符串；解析成对象是 `parseSessionEventRows` 的事） */
  data: string;
  /** 并入语义对象（`Json?` 列）：`{op:'append'}` | `{op:'replace',startSeq,endSeq}`；仅 4 类 surface 行有值 */
  surfaceOp: unknown;
  /** 本行引用 / 遮蔽的 seq 列表（JSON 数组字符串）；同样仅 surface 行有值 */
  sourceEventSeqs: string | null;
  ignorable: boolean;
  turn: number | null;
  step: number | null;
}

/**
 * 取数：**键集分页**（`afterSeq` 之后、最多 `take` 行）
 *
 * 分页键用 `seq` 而不是 offset：它单调、连号，且有 `@@unique([sessionId, seq])` 兜底；
 * 日志只追加 ⇒ 翻页不会因为并发写而漏行 / 重行。
 */
function queryEventRows(sessionId: string, params: { afterSeq?: number; take?: number } = {}) {
  return prisma.askSessionEvent.findMany({
    where: {
      sessionId,
      ...(params.afterSeq === undefined ? {} : { seq: { gt: params.afterSeq } }),
    },
    orderBy: { seq: 'asc' },
    take: params.take, // 最多返回take行
    select: SESSION_EVENT_ROW_SELECT,
  });
}

/** 一页原始行的结论（`/events` 端点的对外契约） */
export interface SessionEventPage {
  rows: SessionEventRowRecord[];
  /** 后面还有 —— 多取一行判出来的，多出来的那一行**不返回** */
  hasMore: boolean;
  /** 下一页的起点；`hasMore` 为 false 时是 null */
  nextAfterSeq: number | null;
}

/**
 * **单页**取数（`/events` 的读法：单响应必须有界，翻页由调用方驱动）
 *
 * 页大小默认 `AGENT_STEP_LIMITS.surfaceRowsPageMax`；服务端对调用方给的 `limit` 做硬夹取
 * （夹取在端点里，本函数只当它已合法）。
 */
export async function loadSessionEventPage(
  sessionId: string,
  params: { afterSeq?: number; limit?: number } = {},
): Promise<SessionEventPage> {
  const limit = params.limit ?? AGENT_STEP_LIMITS.surfaceRowsPageMax;
  const rows = await queryEventRows(sessionId, { afterSeq: params.afterSeq, take: limit + 1 }); // 多取一行

  const hasMore = rows.length > limit; // 第 2001 行只是为了判「还有没有」
  const page = hasMore ? rows.slice(0, limit) : rows; // 多取的那行不返回

  return {
    rows: page,
    hasMore,
    nextAfterSeq: hasMore ? (page.at(-1)?.seq ?? null) : null, // ← 游标 = 本页最后一行的 seq
  };
}

/**
 * 把一个会话的**全部**原始行读出来（内部翻页）
 *
 * 【不设任何体积上界】（2026-10-12）从前这里按 `data` 字符量判一次预算，只有装配侧传 —— 可那个数
 * 与写侧毫无推导关系（写侧只有**单条**拒收，没有会话总量闸），于是「写得进去、问不出来」。
 * **取数不替调用方做策略判断**：判体积是装配侧的事（会话预算，见 `01-额度与预算模型.md` §1）。
 */
async function readAllSessionEventRows(sessionId: string): Promise<SessionEventRowRecord[]> {
  const rows: SessionEventRowRecord[] = [];
  let afterSeq: number | undefined;

  for (;;) {
    const page = await loadSessionEventPage(sessionId, { afterSeq });
    rows.push(...page.rows);

    if (!page.hasMore) return rows;

    afterSeq = page.nextAfterSeq ?? undefined;
  }
}

// 查 AskSessionEvent 表 + parseSessionEventRows（展示 / 审计读法：已落库的必须读得出来）
export async function loadSessionEvents(sessionId: string): Promise<SessionEvent[]> {
  return parseSessionEventRows(await readAllSessionEventRows(sessionId));
}

/**
 * 服务端的历史装配：读全量事件 → 投影成 `LoopMessage`（装配与展示共用同一批投影函数）
 * 不含当轮提问（它在开轮事务里才落库，装配早于它）；不裁剪、不判体积 —— 判据在调用方的会话预算（`免费路径/01` §1）
 * @param turnContextDelimiterSeed 回放选区块时现封用的种子（与在线装配同一颗，§M8 问题 9）
 */
export async function loadServerHistoryMessages(
  sessionId: string,
  turnContextDelimiterSeed: string,
): Promise<LoopMessage[]> {
  const rows = await readAllSessionEventRows(sessionId);

  // 必须保留 assistant 的 `toolCalls` 与 `role:'tool'` 行：循环靠它们把工具调用与结果配成对
  return toLoopMessages(projectMessages(parseSessionEventRows(rows)).messages, turnContextDelimiterSeed);
}

/** 价目表的形状（由 `getPricingTable()` 决定，不在这里另立类型） */
type PricingTable = Awaited<ReturnType<typeof getPricingTable>>;

/**
 * 一轮的**花费**（微元）
 *
 * 【为什么必须单独一个函数】它是投影**给不了**的唯一一件事实：投影是纯函数（不读时钟、
 * 不算钱），而价目表在库里、按后台配置变。现在有两个消费方，必须同一份算法：
 * 1. 详情端点把成本**补进投影的轮**（`annotateTurnCosts`）—— 前台界面直接吃；
 * 2. 后台审计把它写进消息行（`buildSessionMessageRows`）。
 *
 * 价格按**本轮请求发生时刻**取：官方分峰/闲时两档差 2 倍，用当前时刻会在跨界时算错。
 */
function computeTurnCost(turn: ProjectedTurn, pricingTable: PricingTable): number {
  const usage = turn.usage;
  if (!usage || !turn.model) return 0;
  return (
    calculateModelCostMicro(
      turn.model,
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens,
      new Date(turn.finishedAt ?? turn.startedAt),
      pricingTable,
    ).costCnyMicro ?? 0
  );
}

/**
 * 给投影的轮补上花费 —— **详情端点直接交付带钱的投影，不再改形状**
 *
 * 【为什么不再走行形状】投影已经产出了界面要的一切（轮 / 提示 / 步 / 用量），
 * 唯独缺钱。从前这里把投影拆成一行一条消息的 `AskMessage` 形状，前端拿回去又原样
 * 拆回消息项（两份 `mapSessionMessage`）—— 中间那层形状没有任何消费方真正想要。
 */
export async function annotateTurnCosts(
  turns: readonly ProjectedTurn[],
): Promise<Array<ProjectedTurn & { costCnyMicro: number }>> {
  const pricingTable = await getPricingTable();
  return turns.map((turn) => ({ ...turn, costCnyMicro: computeTurnCost(turn, pricingTable) }));
}

/**
 * 投影 → **消息行形状**（字段名沿用旧消息行时代的叫法，改它要连后台审计一起动）
 *
 * 【现在谁还在用】只剩**后台审计**两个端点（`/api/admin/ask/sessions/[id]` 与列表聚合）：
 * 审计要的是「一行一条消息」的扁平形状去数条数、加总 token。面向用户的详情端点
 * （`/api/ask/sessions/[id]`）已改为直接交付投影 + 成本注解（`annotateTurnCosts`）。
 *
 * 【为什么费用不在这里定】算法在 `computeTurnCost`（与详情端点共用）；这里只是把它
 * 写进行里。投影本身是纯函数、**不读价目表**（07 §6）。
 *
 * 【为什么有些字段是 null】`protocol` 与 `latencyMs` 在事件里**目前没有对应事实**
 * （`request/context` 的写入方还没接）：如实留空，**不猜** —— 猜出来的协议名会让人以为
 * 这一轮是那条路径跑的，而猜出来的耗时在排查时比没有更坏。
 */
export async function buildSessionMessageRows(
  projection: SessionProjection,
  sessionId: string,
): Promise<Array<Record<string, unknown>>> {
  const pricingTable = await getPricingTable();
  const rows: Array<{ at: number; row: Record<string, unknown> }> = [];

  for (const turn of projection.turns) {
    if (turn.questionMessageId) {
      rows.push({
        at: turn.startedAt,
        row: {
          id: turn.questionMessageId,
          sessionId,
          role: 'user',
          content: turn.question,
          // 选区（只喂界面：引用行与检索用，绝不进提示词）
          selectionQuote: turn.selection?.quote ?? null,
          selectionHeading: turn.selection?.heading ?? null,
          model: null,
          provider: null,
          protocol: null,
          inputTokens: null,
          outputTokens: null,
          cachedTokens: null,
          costCnyMicro: 0,
          estimated: false,
          outcome: null,
          errorCode: null,
          latencyMs: null,
          createdAt: new Date(turn.startedAt),
        },
      });
    }

    // 不设「该不该画」的判据：投影只装**开过**的轮（`projectTurns` 对找不到 `turn/start` 的组整组丢弃）
    const usage = turn.usage;
    const cost = computeTurnCost(turn, pricingTable);

    rows.push({
      at: turn.finishedAt ?? turn.startedAt,
      row: {
        id: turn.answerMessageId ?? `turn-${turn.turn}`,
        sessionId,
        role: 'assistant',
        content: turn.answer,
        selectionQuote: null,
        selectionHeading: null,
        model: turn.model,
        provider: turn.provider,
        protocol: null,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        cachedTokens: usage?.cacheReadTokens ?? null,
        costCnyMicro: cost,
        estimated: usage?.estimated === true,
        outcome: deriveOutcome(turn.reason),
        errorCode: turn.errorCode,
        latencyMs: null,
        createdAt: new Date(turn.finishedAt ?? turn.startedAt),
      },
    });
  }

  // 界面上的提示行（`app/notice`：只喂展示、不进模型上下文）
  for (const notice of projection.notices) {
    rows.push({
      at: notice.time,
      row: {
        id: notice.id,
        sessionId,
        role: 'system',
        content: notice.text,
        selectionQuote: null,
        selectionHeading: null,
        model: null,
        provider: null,
        protocol: null,
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        costCnyMicro: 0,
        estimated: false,
        outcome: null,
        errorCode: null,
        latencyMs: null,
        createdAt: new Date(notice.time),
      },
    });
  }

  // 没开起来的轮（`app/turn-blocked`）：它们没有 `turn/start`（所以不在 `projection.turns` 里），
  // 但必须让用户刷新后也看得到「这一轮为什么没开起来」—— 措辞由 `TURN_BLOCKED_MESSAGE` 按码拼，
  // 与 `app/notice` 共用同一根前缀（`formatNoticeText`）
  for (const blocked of projection.blockedTurns) {
    rows.push({
      at: blocked.time,
      row: {
        id: blocked.id,
        sessionId,
        role: 'system',
        content: formatTurnBlockedText(blocked.reason, blocked.errorCode),
        selectionQuote: null,
        selectionHeading: null,
        model: null,
        provider: null,
        protocol: null,
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        costCnyMicro: 0,
        estimated: false,
        outcome: null,
        errorCode: blocked.errorCode,
        latencyMs: null,
        createdAt: new Date(blocked.time),
      },
    });
  }

  // 提问 / 回答 / 提示三类按时间升序混排（与从前 `createdAt: 'asc'` 同义）
  return rows.sort((left, right) => left.at - right.at).map((entry) => entry.row);
}
