import { prisma } from '@/lib/prisma';
import { runWithWriteRetry } from '@/lib/retryableWrite';
import { writeSessionEvents } from '@/agent/events/writer';
import { buildStepEndEvent, buildStepStartEvent } from '@/agent/events/sessionEventBuilders';
import { resolveStepErrorCode } from '@/agent/driver/outcomeCodes';
import { billCompletedStep, settleStepInTransaction } from '@/agent/driver/stepBudget';
import type { SessionEventInput } from '@/agent/events/sessionEvents';
import type { LoopModelCallResult } from '@/agent/loop/agentLoop';
import type { TurnIo } from '@/agent/types';

/**
 * **一步一整批**：该步的行先攒在内存，步末与它自己的增量结算**一笔事务**提交（§11.3）
 *
 * 于是「有 `step/end` ⇔ 该步完整 ⇔ 已结算」三者由构造保证。`recordXxx` 是同步 `void`（内核定的），
 * 所以行只能攒着；下一步的闸与收尾必须先 `flushPending`，`seq` 顺序才不会乱。
 */

/** 一步已经攒下的东西（`step/end` 与结算都从它派生） */
interface OpenStep {
  index: number;
  startedAt: number;
  rows: SessionEventInput[];
  result: LoopModelCallResult | null;
  failure: unknown;
  /** 已经吐过正文的那半次失败（见 `channelRequest.UpstreamPartialError`） */
  partialFailureCode: string | null;
}

export interface StepBatch {
  /** 开一步（紧随 `model_call_started`）：`step/start` 排批首；返回它的行 id（帧要复用同一个 id） */
  open(stepIndex: number, startedAt: number): { id: string };
  /** 往当前步塞一行（步外塞行是编程错误：抛） */
  push(row: SessionEventInput): void;
  /** 记下这一步的模型产出 —— 结算（实收）与助手消息都从它取 */
  noteResult(result: LoopModelCallResult): void;
  /** 记下这一步的模型调用失败 —— `step/end` 的状态与细码由它派生 */
  noteFailure(error: unknown): void;
  /** 该步的回答被中途切断（超时 / 上游断流）：记下它的类别，`step/end` 与助手消息都从它取码 */
  notePartialFailure(errorClass: string): void;
  /** 当前步的结果（`recordAssistantMessage` 要它的内容块与用量） */
  currentResult(): LoopModelCallResult | null;
  /** 当前步「回答被中途切断」的类别码（助手消息只记它，轮的结论码在 `turn/end`） */
  currentPartialFailureCode(): string | null;
  /** 步末（`step_finished`）：补 `step/end` 并提交该步；返回那行的快照（帧直接用它，不另算一遍） */
  closeAtStepEnd(): StepEndSnapshot | null;
  /** 上一批的提交落地之前不许继续（同一批的行不许被后一批插到前面去） */
  flushPending(): Promise<void>;
}

/** `step/end` 的快照（步快照帧的终态字段直接取它） */
export interface StepEndSnapshot {
  status: 'ok' | 'error' | 'aborted';
  errorCode: string | null;
  latencyMs: number;
  startedAt: string;
  finishedAt: string;
}

/**
 * 造一个「一步一整批」的批次：`open` 攒该步的行，`closeAtStepEnd` 补上 `step/end` 并把这批行与这一步的
 * 增量结算**一笔事务**提交；调用方在下一步与收尾之前必须先 `await flushPending()`（顺序即 `seq` 顺序）。
 */
export function createStepBatch(params: {
  sessionId: string;
  userId: string;
  turn: number;
  period: string;
  /** 游客本轮日键：结算时累加进全站游客日预算；登录用户为 null */
  guestDayKey?: string | null;
  reservationId: string;
  /** 兜底记账的输入 token：取**当下**的值（压缩会重建消息并重算它，快速失败时不读） */
  fallbackInputTokens: () => number;
  requestSignal: AbortSignal;
  io: TurnIo;
  /** 真正服务当前步的那条通道（结算按它记池子用量）；还没定下来时给 null */
  currentModelId: () => string | null;
}): StepBatch {
  let open: OpenStep | null = null;
  let pending: Promise<void> | null = null;

  /** 「该步全部行 + 该步增量结算」一笔事务，提交后顺带下发一帧 `quota` */
  async function commit(step: OpenStep): Promise<void> {
    const billing = step.result ? billCompletedStep(step.result, params.fallbackInputTokens()) : null;
    const modelId = params.currentModelId();

    const updated = await runWithWriteRetry('commitLoopStep', () =>
      prisma.$transaction(
        async (tx) => {
          await writeSessionEvents(tx, params.sessionId, step.rows);
          if (!billing || !modelId) return null;
          return settleStepInTransaction(tx, {
            userId: params.userId,
            period: params.period,
            guestDayKey: params.guestDayKey,
            reservationId: params.reservationId,
            modelId,
            billing,
          });
        },
        { timeout: 10000 },
      ),
    );

    if (!updated) return;
    params.io.sendFrame({
      type: 'quota',
      code: updated.isExhausted ? 'exhausted' : 'normal',
      remaining: updated.remainingTokens,
    });
  }

  return {
    /** 开一步：新起本步这一批，首行铺 `step/start`（此后本步的行都进这一份） */
    open(stepIndex, startedAt): { id: string } {
      // 内核只开模型步：工具执行不占步号，块挂在同一步里
      const startRow = buildStepStartEvent({
        context: { turn: params.turn, step: stepIndex, time: startedAt },
      });
      open = {
        index: stepIndex,
        startedAt,
        rows: [startRow],
        result: null,
        failure: null,
        partialFailureCode: null,
      };
      return { id: startRow.id };
    },

    /** 该步的所有事件行先进 rows（push），首行是 step/start； */
    push(row): void {
      if (!open) throw new Error('事件行落在了步外：步的边界由 open / closeAtStepEnd 界定');
      open.rows.push(row);
    },

    /** 存下这一步的产出：`currentResult` 与步末提交（`billCompletedStep`）都读它 */
    noteResult(result): void {
      if (open) open.result = result;
    },

    /** 存下这一步的失败：步末据此把 `step/end` 写成 `error`（切断那半次走 `notePartialFailure`） */
    noteFailure(error): void {
      if (open) open.failure = error;
    },

    /** 记下【被中断】的状态码 */
    notePartialFailure(errorClass): void {
      if (!open) return;
      // 切断那半次不是「失败」：回答已归档，码只作细分（状态仍按 signal 判）
      open.failure = null;
      open.partialFailureCode = errorClass;
    },

    /** 读本步产出 —— **必须在 `closeAtStepEnd` 之前读**（关步后这一批已交出去，只会读回 null） */
    currentResult(): LoopModelCallResult | null {
      return open?.result ?? null;
    },

    /** 读本步【被中断】的状态码（与产出同寿：只在步内读得到） */
    currentPartialFailureCode(): string | null {
      return open?.partialFailureCode ?? null;
    },

    /** 关步：补 `step/end`（状态 = `error` / `aborted` / `ok`），并把本步整批交给落库 */
    closeAtStepEnd(): StepEndSnapshot | null {
      const step = open;
      open = null;
      if (!step) return null;

      const finishedAt = Date.now();
      const status = step.failure ? 'error' : params.requestSignal.aborted ? 'aborted' : 'ok';
      const errorCode =
        step.partialFailureCode ??
        resolveStepErrorCode({
          failure: step.failure,
          answerResult: step.result,
        });
      const endRow = buildStepEndEvent({
        context: { turn: params.turn, step: step.index, time: finishedAt },
        status,
        errorCode,
      });
      step.rows.push(endRow);

      pending = commit(step);
      // 帧用的快照在**内存里**构造：起止与耗时不再写进事件（读侧用两行的 time 列重算），
      // 但实时界面要它们，所以这里必须返回完整的一份。
      return {
        status,
        errorCode,
        latencyMs: finishedAt - step.startedAt,
        startedAt: new Date(step.startedAt).toISOString(),
        finishedAt: new Date(finishedAt).toISOString(),
      };
    },

    /** 等本步那一批真正落库完（一步一整批，关轮前必须等它） */
    async flushPending(): Promise<void> {
      const inFlight = pending;
      pending = null;
      if (inFlight) await inFlight;
    },
  };
}
