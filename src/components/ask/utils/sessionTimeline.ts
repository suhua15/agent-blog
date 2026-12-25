import type { AgentStepEvent } from '@/agent/events/steps';
import type { ProjectedNotice, ProjectedTurn } from '@/agent/events/sessionProjection';
import { deriveOutcome } from '@/agent/events/turnOutcome';
import { MANUAL_COMPACT_COMMAND } from '@/agent/manualCompactCommand';
import type { AskMessageItem } from '../conversation/types';

/**
 * 事件日志投影 → 界面消息项的**唯一一份映射**
 *
 * 【它取代什么】从前这条路要过两层形状：服务端 `buildSessionMessageRows` 把投影拆成
 * 「一行一条消息」（字段名对齐已删的 `AskMessage` 表），客户端再写一份 `mapSessionMessage`
 * 把它拆回消息项 —— 而且前台对话、历史问答展开、后台控制台各写一遍
 * （两份 `mapSessionMessage` + 三处 `groupStepsByAssistantMessage` 接线）。
 * 现在服务端交付投影本身（`GET /api/ask/sessions/[id]`），映射只有这一份，三个消费方共用。
 *
 * 【步骤怎么挂到回答上】不再靠「这条回答前面最近的那条 user 消息」去猜：投影的每一轮
 * 本来就带 `questionMessageId`（本轮提问的事件 id），而每个 `AgentStepEvent` 都带
 * `userMessageId`（它属于哪次提问）—— 锚点匹配退化成一次查表。
 */

/** 投影的轮 + 服务端补上的花费（`annotateTurnCosts`） */
export type TimelineTurn = ProjectedTurn & { costCnyMicro: number };

/** 详情端点下发的投影三件（在 `GET /api/ask/sessions/[id]` 响应的 `session` 里） */
export interface SessionTimelinePayload {
  turns: readonly TimelineTurn[];
  /** 压缩证据（`compaction/summary`）：驱动「前 N 轮已压缩」分隔行；缺省即没有压过 */
  compactions?: readonly { turn: number; summarizedTurns: number }[];
  notices: readonly ProjectedNotice[];
  /** 执行轨迹；拉不到即空数组（旧会话本来就没有步） */
  steps: readonly AgentStepEvent[];
}

export interface SessionTimelineOptions {
  /**
   * 时间显示格式，由消费方决定：前台对话是本地 `HH:mm`，后台控制台是相对时间，
   * 历史列表是 `MM-DD HH:mm`。
   *
   * 传进来的是**毫秒时间戳**（投影里就是这个形状），不必先格式化成 ISO 再 parse 回来。
   */
  formatTime: (time: number) => string;
}

/**
 * 毫秒时间戳 → 消息项上的 ISO 字符串
 *
 * 保留原始时间（而不只是 `timeStr`）是为了**费用重算**：官方分峰/闲时两档价，
 * 重算历史花费必须用这条消息当时的时间，不能用「现在」。
 */
function toIsoString(time: number): string {
  return new Date(time).toISOString();
}

/**
 * 把一次会话的投影摊成界面消息项（提问 / 回答 / 系统提示），按时序升序
 *
 * 【为什么要在这里混排】投影把问答放在 `turns`、把界面提示放在 `notices`，
 * 而界面要的是**一条**时间线 —— 与从前服务端行形状里那次按时间排序同义。
 */
export function projectionToMessageItems(
  { turns, compactions = [], notices, steps }: SessionTimelinePayload,
  { formatTime }: SessionTimelineOptions,
): AskMessageItem[] {
  // 步骤按「它属于哪次提问」建桶（`AgentStepEvent.userMessageId` 就是提问的事件 id）
  const stepsByQuestionMessageId = new Map<string, AgentStepEvent[]>();
  for (const step of steps) {
    const bucket = stepsByQuestionMessageId.get(step.userMessageId);
    if (bucket) bucket.push(step);
    else stepsByQuestionMessageId.set(step.userMessageId, [step]);
  }

  const entries: Array<{ at: number; item: AskMessageItem }> = [];

  for (const turn of turns) {
    const answerAt = turn.finishedAt ?? turn.startedAt;

    // 这一轮做过压缩 ⇒ 提问前插一条分隔行（同一时刻先插入者排在前，靠 `sort` 的稳定性保证）
    const compaction = compactions.find((item) => item.turn === turn.turn);
    if (compaction) {
      entries.push({
        at: turn.startedAt,
        item: {
          id: `compaction-${turn.turn}`,
          role: 'system',
          content: `前 ${compaction.summarizedTurns} 轮对话已压缩`,
          timeStr: formatTime(turn.startedAt),
          createdAt: toIsoString(turn.startedAt),
        },
      });
    }

    // 拿不到提问事件 id 的轮没有提问气泡（判据与从前行形状里的 `if (turn.questionMessageId)` 一致）
    if (turn.questionMessageId) {
      entries.push({
        at: turn.startedAt,
        item: {
          id: turn.questionMessageId,
          role: 'user',
          content: turn.question,
          timeStr: formatTime(turn.startedAt),
          createdAt: toIsoString(turn.startedAt),
          // 本轮选区：只喂界面（提问气泡里的引用行与 `§` chip），绝不进模型上下文
          selectionQuote: turn.selection?.quote ?? null,
          selectionHeading: turn.selection?.heading ?? null,
        },
      });
    }

    // 不设「该不该画」的判据：投影只装**开过**的轮（`projectTurns` 对找不到 `turn/start` 的组整组丢弃）。
    // 空回答的轮也必须画 —— 它过去整轮静默消失，界面上只剩一句提问。
    // 例外：被中断的手动 `/compact` 没有回答，提示行已写明「已中断 / 计入多少」⇒ 空占位与它互斥。
    const isAbortedManualCompact =
      turn.reason === 'aborted' &&
      turn.answer.trim().length === 0 &&
      turn.question.trim() === MANUAL_COMPACT_COMMAND;
    if (isAbortedManualCompact) continue;

    // 失败轮已有落库的提示行（同一时刻）⇒ 不再画空助手气泡，否则界面上是「空回复 + 系统提示」两截。
    // 判据用 `errorCode` 而不是 `reason`：历史上有一批失败被错记成 `completed`（空快照走了 partial），
    // 旧会话也得按同一页面规则收口；没有提示行的旧轮仍画空占位，保留「本轮失败」徽标。
    const hasFailureNotice =
      turn.finishedAt !== null && notices.some((notice) => notice.time === turn.finishedAt);
    if (turn.answer.trim().length === 0 && turn.errorCode !== null && hasFailureNotice) continue;

    const usage = turn.usage;
    entries.push({
      at: answerAt,
      item: {
        id: turn.answerMessageId ?? `turn-${turn.turn}`,
        role: 'assistant',
        content: turn.answer,
        model: turn.model ?? undefined,
        timeStr: formatTime(answerAt),
        createdAt: toIsoString(answerAt),
        // atom 只挂回答：额度条的轮次计数与费用明细面板都按「带 atom 的助手消息」取
        atom: {
          model: turn.model ?? undefined,
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          cachedTokens: usage?.cacheReadTokens,
          costCnyMicro: turn.costCnyMicro,
          estimated: usage?.estimated === true,
        },
        outcome: deriveOutcome(turn.reason),
        errorCode: turn.errorCode,
        steps: turn.questionMessageId ? stepsByQuestionMessageId.get(turn.questionMessageId) : undefined,
      },
    });
  }

  for (const notice of notices) {
    entries.push({
      at: notice.time,
      item: {
        id: notice.id,
        role: 'system',
        content: notice.text,
        timeStr: formatTime(notice.time),
        createdAt: toIsoString(notice.time),
      },
    });
  }

  return entries.sort((left, right) => left.at - right.at).map((entry) => entry.item);
}
