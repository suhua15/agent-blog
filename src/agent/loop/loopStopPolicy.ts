import {
  LOOP_STOP_MESSAGE,
  type AgentLoopGuardLimits,
  type AgentLoopStopReason,
  type AgentLoopUsage,
} from '@/agent/loop/loopGuards';

/**
 * 停因 → 行为的**策略**（纯函数，不认识 IO）
 *
 * 【为什么与 `loopGuards` 分开】`loopGuards` 只回答「现在必须停下来了吗」；
 * 本模块回答「停下来之后怎么办」：哪些停因值得**先要一份作答**再停，以及给用户看哪句话。
 * 两者的变更原因不同 —— 加一档护栏改前者，改收尾策略或改文案改后者。
 * 拆开之前这两件事都硬编码在循环体里，于是「加一档值得先作答的停因」要改的是状态机的肚子。
 */

/** 尾部两步的编排形态（按「还剩几步」判定；把它从循环骨架里抽出来，加一档尾部行为只改这一处） */
export type TailPlan =
  /** 常态步：声明工具、正常调 */
  | 'normal'
  /** 乐观收尾步（倒数第二步）：`tools` 区不动，只在消息尾部追加一句「别再调工具」 */
  | 'optimistic_end'
  /** 兜底作答步（最后一步）：摘掉 `tools`，且这一步请求的调用谁都不执行 */
  | 'final_answer';

/**
 * 尾部两步的策略（纯函数）：步数上限必须给**作答**留出最后两步 —— 倒数第二步请它收口（乐观，`tools`
 * 还声明着），最后一步强制作答（摘 `tools`，响应里因此不可能有工具调用）。见 `loopGuards.maxStepsPerRun`
 * 里那句「资料到手却没步数作答」的事故。
 */
export function resolveTailPlan(stepsLeft: number): TailPlan {
  if (stepsLeft <= 1) return 'final_answer';
  return stepsLeft === 2 ? 'optimistic_end' : 'normal';
}

/**
 * 这个停因是否值得**先强制一份作答**再收尾
 *
 * ⚠️ 只对**结构性**原因成立（工具连续失败）：这类情况下的问题是「没有轮次了」，
 * 而不是「不该再花钱」。token 与墙钟护栏**不**走这条路 —— 那两条封的正是钱与时间本身。
 *
 * ⚠️ 一步都不剩时不能再造一步：强行造出来的那一步会越过 `maxTotalSteps`，
 * 而**服务端并不校验步号上界**（只查它是不是计数），真正的拦就是这里的判断。
 */
export function shouldForceFinalAnswer(
  reason: AgentLoopStopReason,
  usage: AgentLoopUsage,
  limits: AgentLoopGuardLimits,
): boolean {
  if (usage.usedSteps >= limits.maxTotalSteps) return false;
  return reason === 'consecutive_tool_failures';
}

/**
 * 面向用户的停止说明 —— `conclude`（返回值）与 `endTurn`（落库）的**唯一**推导处
 *
 * ⚠️ 必须只有这一处：两边各推一遍的话，哪天给某个停因单独补一句文案，
 * 「界面显示的」与「库里记的」会静默分叉（一边有话说、一边没有），而类型检查完全看不出来。
 *
 * `'error'` 是循环之外的一档（模型调用失败被原样抛出）：它没有面向用户的文案 ——
 * 异常本身就是用户要看到的东西。
 */
export function resolveStopMessage(
  reason: AgentLoopStopReason | 'error',
  message?: string,
): string | null {
  if (message !== undefined) return message;
  if (reason === 'error') return null;
  return LOOP_STOP_MESSAGE[reason] ?? null;
}
