import { AGENT_STEP_LIMITS } from '@/agent/events/steps';

/**
 * Agent 循环的护栏（纯计算，两路共用同一套机制）
 *
 * 【护栏分两类，这是本模块最重要的一条约定】
 * - **结构护栏**（`AgentLoopStructuralLimits`）：防「跑不动了」，两路共用默认值；
 * - **预算护栏**（`AgentLoopGuardLimits.maxTotalTokens`）：防「花钱」，**取值由路径给**，
 *   内核不提供默认值 —— 详见该接口的说明。
 *
 * 【为什么护栏是独立的一个模块】
 * 「什么时候必须停下来」是一套**纯数学判断**，跟跑在浏览器还是服务器、跟第几步调了什么工具都无关。
 * 把它抽成纯函数之后：① 免费路径将来复用同一份判定；② 不依赖任何 IO，能被临时探针脚本直接断言
 * （本项目没有测试框架，能纯函数化的地方就纯函数化，靠 `pnpm lint` + `tsc` 兜结构性错误）。
 *
 * 【设计原则：超限必须显式告知，绝不静默截断】
 * 「悄悄少跑几步」和「悄悄多花用户的钱」是同一类错误 —— 用户会以为任务做完了。
 * 所以每个护栏都配一句面向用户的话（`LOOP_STOP_MESSAGE`），由调用方展示。
 */

/**
 * 循环停下来的原因
 *
 * 除 `completed` 与 `aborted` 外，其余都是**护栏触发**，必须让用户看见。
 */
export type AgentLoopStopReason =
  /** 模型不再要求调用工具 —— 正常收尾 */
  | 'completed'
  /** 用户点了停止 */
  | 'aborted'
  /** 总步数达到上限 */
  | 'max_total_steps'
  /** 累计 token 达到上限 */
  | 'max_total_tokens'
  /** 墙钟超时 */
  | 'max_wall_clock'
  /** 连续多次工具执行失败 */
  | 'consecutive_tool_failures';

/**
 * 结构护栏：防的是「跑不动了」，与「谁掏钱」无关
 *
 * 两路共用同一组默认值 —— 它的每一项都在回答「这个 run 还能不能继续」，
 * 而不是「还花不花得起」。
 */
export interface AgentLoopStructuralLimits {
  /**
   * 一次 run 的**模型调用次数**上限（= 步数；工具执行不占步号，见 `steps.ts` 的 `maxStepsPerRun`）
   *
   * ⚠️ 它与 `AGENT_STEP_LIMITS.maxStepsPerRun` 同源（`DEFAULT_AGENT_STRUCTURAL_LIMITS` 直接取那个常量），
   * 但**服务端并不校验步号上界**：事件写入端点只校验形状与体积（`isCount(step)`，
   * 见 `sessionEvents.ts` 的 `validateSessionEventInput`），不会因为第 12 步而拒收。
   * 真正拦住越界的是这里的护栏 —— 循环跑不到 `maxTotalSteps + 1` 步。
   *（2026-09-27 更正：此前本注释声称「写入端点会拒绝 `stepIndex > maxStepsPerRun` 的步」，
   * 那是幻觉 —— 全仓没有任何这样的检查。）
   *
   * ⚠️ **循环会给「最终作答」留出最后一步**（`agentLoop.ts`：留不下下一步就转收尾作答）：
   * 步数用尽时用户拿到的必须是一份真实回答，而不是一句开场白。
   */
  maxTotalSteps: number;
  /** 一次 run 的墙钟上限（毫秒） */
  maxWallClockMs: number;
  /**
   * 连续多少次工具执行失败就停（任何一次成功都会清零）
   *
   * 取 2 的理由是语义而不是预算：连续两次失败已足够说明环境有问题，再试只是继续烧用户的钱。
   * ⚠️ **它与 `maxTotalSteps` 不再耦合**（2026-09-27 起）：工具执行不占步号，一次 run 里能跑多少次
   * 工具只受步数与墙钟间接约束。旧注释里的「总步数 = 2 × 工具次数 + 1」是工具吃步号时代的算式，已作废。
   */
  maxConsecutiveToolFailures: number;
}

/**
 * 完整护栏 = 结构护栏 + 预算护栏
 *
 * 【为什么预算必须由调用方给，不能有共用默认值（2026-09-16 定稿）】
 * 曾经 `maxTotalTokens: 40_000` 被当成两路共用的默认值发下去，而自费路径的窗口是 1,000,000 ——
 * 那个数只占窗口 **4%**，却把用户的长任务掐死在半路。**预算属于路径策略，不属于内核**：
 * - 💰 免费路径：由额度池派生（站点掏钱 → 硬上限）；
 * - 👤 自费路径（2026-10-11 已整体删除）：当时由窗口反推、默认**不设**花费上限 —— 那个窗口反推函数
 *   （`resolveInputTokenBudget`）也随它一起删了，别照抄那条路子。
 * 完整论证见 `docs/topics/划词问答agent/05-上下文与成本策略.md` §二。
 */
export interface AgentLoopGuardLimits extends AgentLoopStructuralLimits {
  /** 一次 run 累计消耗的 token 上限（输入 + 输出）；`null` = 不设 */
  maxTotalTokens: number | null;
}

/** 结构护栏的默认值（**预算不在其中** —— 它必须由调用方按路径给出，见上） */
export const DEFAULT_AGENT_STRUCTURAL_LIMITS: AgentLoopStructuralLimits = {
  maxTotalSteps: AGENT_STEP_LIMITS.maxStepsPerRun,
  /** 一次 run 的墙钟上限（毫秒）；12 步要跑得完，见 `AGENT_STEP_LIMITS.maxStepsPerRun` 的注释 */
  maxWallClockMs: 180_000,
  // 2 而不是 3：连续两次失败已足够说明环境有问题，再试一次只是继续烧用户的钱
  maxConsecutiveToolFailures: 2,
};

/** 一次 run 的实时用量（由循环每轮更新后交给 `evaluateAgentLoopGuard`） */
export interface AgentLoopUsage {
  /** 已用掉的步数（= 已发生的模型调用次数；工具执行不占步号） */
  usedSteps: number;
  /** 累计输入 + 输出 token */
  totalTokens: number;
  /** 已过去的墙钟毫秒数 */
  elapsedMs: number;
  /** 当前连续工具失败次数 */
  consecutiveToolFailures: number;
}

/**
 * 面向用户的停止说明（护栏触发时由调用方展示；正常收尾与用户中断不需要它）
 *
 * ⚠️ **每一句都必须兑现得了**。「可以让我『继续』接着往下做」这类话不能写：
 * 一次 run 结束就是结束了 —— 步数预算归零重来、模型对「上一轮为什么停」的推理过程也不保留
 * （已读到的**正文**会随历史进入下一轮 —— 它就是历史里那条 `tool/result` 事件，但那是资料，
 * 不是它当时的判断）。
 * 所以措辞只承诺**这一轮**发生了什么，并如实把边界算在自己头上（「没读到的部分是我没覆盖到」）——
 * 不写「请拆小一点再问」这类话：那会把**检索能力不足**翻译成**用户提问方式不对**，
 * 而一次 run 结束即归零，模型也不会记得上一轮为什么停。
 */
export const LOOP_STOP_MESSAGE: Partial<Record<AgentLoopStopReason, string>> = {
  max_total_steps:
    '本轮的工具与作答步数已用完。上面这份回答是**只根据本轮读到的内容**写的 —— 凡是我没能读到、或没能核实的部分，回答里就没有。',
  max_total_tokens: '本轮累计用量已达上限，为不再增加花费已停止，**这次没有生成完整回答**。',
  max_wall_clock: '本轮耗时已达上限，为不让您继续等已停止，**这次没有生成完整回答**。',
  consecutive_tool_failures:
    '连续两次调用工具都失败了，本轮不再继续调用工具。上面这份回答是**只根据本轮读到的内容**写的 —— 可能是工具暂时不可用，或参数不对。',
};

/**
 * 该停止原因是否属于「护栏触发」（而非正常收尾 / 用户中断）
 *
 * 护栏停下意味着**回答是被提前切断的**，调用方需要据此给用户一句说明、
 * 并在落库时用一个明确的错误码与「正常答完」区分开。
 */
export function isGuardStopReason(reason: AgentLoopStopReason): boolean {
  return (
    reason === 'max_total_steps' ||
    reason === 'max_total_tokens' ||
    reason === 'max_wall_clock' ||
    reason === 'consecutive_tool_failures'
  );
}

/**
 * 判断当前是否必须停下来
 *
 * 检查顺序是固定的（先结构、再预算，最后失败次数），**返回第一个命中的护栏**：
 * 1. 总步数 —— 它同时是数据库侧 `stepIndex` 的上界，越界的轨迹根本存不进去；
 * 2. 累计 token —— 只在预算护栏设了值时才有意义（`null` 表示这条路径不设预算）；
 * 3. 墙钟 —— 再等下去用户已经走开了；
 * 4. 连续工具失败 —— 反复失败通常是环境问题，重试只是浪费时间。
 *
 * `limits` **没有默认值**：预算必须由调用方按路径给出（见 `AgentLoopGuardLimits` 的说明），
 * 内核不替任何一条钱路拍数字。
 *
 * @returns 命中的护栏；都没命中时返回 `null`（可以继续下一步）
 */
export function evaluateAgentLoopGuard(
  usage: AgentLoopUsage,
  limits: AgentLoopGuardLimits,
): AgentLoopStopReason | null {
  if (usage.usedSteps >= limits.maxTotalSteps) return 'max_total_steps';
  if (limits.maxTotalTokens !== null && usage.totalTokens >= limits.maxTotalTokens) {
    return 'max_total_tokens';
  }
  if (usage.elapsedMs >= limits.maxWallClockMs) return 'max_wall_clock';
  if (usage.consecutiveToolFailures >= limits.maxConsecutiveToolFailures) {
    return 'consecutive_tool_failures';
  }
  return null;
}
