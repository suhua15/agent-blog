import { isGuardStopReason, type AgentLoopStopReason } from '@/agent/loop/loopGuards';
import { resolveStopMessage } from '@/agent/loop/loopStopPolicy';
import { toLoopOutcome } from '@/agent/loop/loopOutcome';
import type { LoopAccounting } from '@/agent/loop/loopAccounting';
import type { AgentLoopDriver, AgentLoopEvent, AgentLoopOutcome } from '@/agent/loop/agentLoop';

/**
 * 步与轮的**边界纪律**（一步恰好关一次、一轮恰好关一次）
 *
 * 【为什么独立成一个对象】「一轮的终点只有一个出口」这条承诺靠三件事一起成立：
 * 先关步、再广播 `stopped`、最后让驱动落 `turn/end`（含日志队列刷干）。
 * 收进一处之后，循环体里**不可能**再长出第二条收尾路径 ——
 * 这正是 2026-09-27 那次事故（终局步之后没有下一次模型调用，`turn/end` 无处可写、
 * 要靠 `archiveFinalAnswer` 补投）的防线。
 *
 * ⚠️ 关步与关轮都必须**恰好一次**：漏了它，日志里那一步永远停在 `step/start`、
 * 那一轮永远停在 `turn/start` —— 而下一轮会数出**同一个轮号**（`turns.length + 1`
 * 数的是 `turn/start`），两轮从此串在一起；「有 start 没 end = 这步没跑完」
 * 这条崩溃判据也开始误报（而它正是步边界的用途）。
 *
 * ⚠️ 返回的方法**全部是箭头闭包、不依赖 `this`** —— 循环可以把 `lifecycle.openStep`
 * 直接当回调传给 `runModelStep`（拆掉引用也不会丢 this）。
 */
export interface TurnLifecycle {
  /** 开一步（紧随 `model_call_started` 之后调，那一刻驱动才刚写下 `step/start`） */
  openStep(stepIndex: number): void;
  /** 关掉当前这一步（**恰好一次**；没有开着的步时是空操作） */
  closeStepOnce(): void;
  /**
   * 一轮的终点：**唯一出口**
   *
   * 两件事，顺序不能反：① 广播 `stopped`（轨迹与界面据此知道这轮的结论）；
   * ② 让驱动把 `turn/end` 落库 —— 轮边界是日志里的**分轮依据**，它写不到，
   * 下一轮的编号与分组就全错。先关步、再关轮：`step/end` 必须是该步的最后一条、
   * `turn/end` 必须是这一轮的最后一条。
   */
  conclude(reason: AgentLoopStopReason, message?: string): Promise<AgentLoopOutcome>;
  /**
   * 异常路径的收尾：关步 + 关轮，**不吞原始异常**
   *
   * 调用方负责把原始异常原样抛出 —— 「先广播失败事件、再原样抛出」是循环对调用方的
   * 既有契约（界面的报错文案一行都不用改）。关轮本身失败只额外记一条 warn：
   * 它不能盖过用户真正要看到的那个失败原因。
   */
  failTurnWithError(): Promise<void>;
}

/** 造一份**步与轮的边界守卫**（纯内存闭包）：关步 / 关轮各只许一次，收尾结论也从这里出 */
export function createTurnLifecycle(params: {
  driver: AgentLoopDriver;
  turn: number;
  accounting: LoopAccounting;
  emit: (event: AgentLoopEvent) => void;
  now: () => number;
  startedAt: number;
}): TurnLifecycle {
  const { driver, turn, accounting, emit, now, startedAt } = params;

  /** 最后一个开过的步号 —— 它同时是 `stopped` 事件的坐标（没有步时是 0） */
  let lastStepIndex = 0;
  /**
   * 当前是否**有一步开着**（已广播 `model_call_started`、还没广播 `step_finished`）——
   * `openStep` 置 true，`closeStepOnce` 广播完 `step_finished` 置 false
   */
  let stepIsOpen = false;
  /** 这一轮是否已经关过（`turn/end` 只能写一次；异常路径与正常路径都要经过它） */
  let turnEnded = false;

  /** 关掉当前步：没开着就空操作；开着就广播 `step_finished`（该步的**最后一条**） */
  const closeStepOnce = (): void => {
    if (!stepIsOpen) return;
    stepIsOpen = false;
    emit({ type: 'step_finished', stepIndex: lastStepIndex, finishedAt: now() });
  };

  /**
   * 关掉这一轮（**恰好一次**）
   *
   * 异常路径与正常路径都要经过它：模型调用失败时循环把异常**原样抛出**（这是既有契约），
   * 但若不先关轮，日志里这一轮就永远停在 `turn/start` —— 而下一轮会算出**同一个轮号**，
   * 两轮从此串在一起。
   */
  const endTurnOnce = async (reason: AgentLoopStopReason | 'error', message?: string): Promise<void> => {
    if (turnEnded) return;
    turnEnded = true;
    await driver.endTurn({
      turn,
      reason,
      // 护栏原因本身就是最准的细码（`turn/end.reason` 只有四档，说不出是哪一条护栏）；
      // 异常那一档的细码由驱动自己填 —— 最近一次失败是什么，只有它知道
      errorCode: reason === 'error' || !isGuardStopReason(reason) ? null : reason,
      stopMessage: resolveStopMessage(reason, message),
    });
  };

  /** 开一步：记下步号（它同时是 `stopped` 事件的坐标）并置「有一步开着」 */
  const openStep = (stepIndex: number): void => {
    lastStepIndex = stepIndex;
    stepIsOpen = true;
  };

  /** 一轮正常收尾的**唯一出口**：关步 → 广播 `stopped` → 关轮（`turn/end`）→ 摊出 `AgentLoopOutcome` */
  const conclude = async (reason: AgentLoopStopReason, message?: string): Promise<AgentLoopOutcome> => {
    closeStepOnce();
    // 这条 `stopped` 当前**无有效消费方**（轨迹侧是显式空 case）：停止结论由返回值与 `turn/end` 交付
    emit({ type: 'stopped', reason, stepIndex: lastStepIndex, finishedAt: now() });
    await endTurnOnce(reason, message);
    // 结论的**字段映射**在 `toLoopOutcome`（纯函数，能被探针直接断言）；这里只管边界与时机
    return toLoopOutcome({
      totals: accounting.toOutcomeTotals(),
      stopReason: reason,
      stopMessage: resolveStopMessage(reason, message),
      elapsedMs: now() - startedAt,
    });
  };

  /** 异常路径的收尾：关步 + 关轮，但**不吞**原始异常（关轮自己失败只记一条 warn，异常照旧由调用方抛） */
  const failTurnWithError = async (): Promise<void> => {
    closeStepOnce();
    await endTurnOnce('error').catch((endTurnError: unknown) => {
      // 关轮失败**不能吞掉原始异常**（那才是用户要看到的失败原因）：额外记一条就够
      console.warn('[Ask Loop] 关轮失败（原始异常优先）', endTurnError);
    });
  };

  return { openStep, closeStepOnce, conclude, failTurnWithError };
}
