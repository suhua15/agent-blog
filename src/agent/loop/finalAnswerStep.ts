import { modelOutputText } from '@/agent/loop/modelOutput';
import { runModelStep } from '@/agent/loop/modelStep';
import type { LoopAccounting } from '@/agent/loop/loopAccounting';
import type { TurnLifecycle } from '@/agent/loop/loopLifecycle';
import type {
  AgentLoopDriver,
  AgentLoopEvent,
  AgentLoopOutcome,
  LoopMessage,
  LoopUserMessage,
} from '@/agent/loop/agentLoop';
import type { AgentLoopStopReason } from '@/agent/loop/loopGuards';

/** 一步都没产出回答时对用户说的那句话 —— 零步可造、或兜底步也没吐内容 */
const NO_ANSWER_MESSAGE = '**这次没有生成回答**（本轮没能得到可用的内容，已停止）。';

/**
 * **兜底作答步**：用最后一步换一份**真实存在**的回答（护栏 / 步数用尽 / 收尾步违规三个入口共用）
 *
 * 与普通模型步共用 `runModelStep`（那串字节纪律写两遍就会漂两次）；`toolsEnabled: false` 是**结构性
 * 保证**：请求里没有 `tools`，响应就不可能有 `tool_calls`（有也没人执行，配对校验会把整轮丢掉）。
 */
export async function runFinalAnswerStep(params: {
  driver: AgentLoopDriver;
  emit: (event: AgentLoopEvent) => void;
  now: () => number;
  messages: LoopMessage[];
  signal: AbortSignal;
  turn: number;
  /** **已经**用掉的步数：函数自己判还能不能造这一步（一步都不剩就如实收尾，绝不越界造步） */
  usedSteps: number;
  maxTotalSteps: number;
  /** 为什么走到兜底分支（护栏原因或步数用尽）；它会原样落进 `turn/end` 与返回的结论 */
  reason: AgentLoopStopReason;
  /** 注入给模型的最后那句话（与普通步同形：`push` 的同时落库，落库与发送同一份字节） */
  injectedBeforeStep: LoopUserMessage;
  lifecycle: TurnLifecycle;
  accounting: LoopAccounting;
}): Promise<AgentLoopOutcome> {
  const { lifecycle, accounting, reason } = params;

  if (params.signal.aborted) return await lifecycle.conclude('aborted');
  if (params.usedSteps >= params.maxTotalSteps) {
    return await lifecycle.conclude(reason, NO_ANSWER_MESSAGE);
  }

  const answer = await runModelStep({
    driver: params.driver,
    emit: params.emit,
    now: params.now,
    messages: params.messages,
    signal: params.signal,
    turn: params.turn,
    stepIndex: params.usedSteps + 1,
    toolsEnabled: false,
    injectedBeforeStep: params.injectedBeforeStep,
    onStepOpened: lifecycle.openStep,
    absorbModelCall: accounting.absorbModelCall,
  });

  // 兜底步也可能**什么都没吐**（没声明工具时上游仍可能只回一个空 delta）—— 那就如实说「这次没有生成回答」，
  // 别让 `max_total_steps` 那句（「上面这份回答…」）撒谎
  return await lifecycle.conclude(
    reason,
    modelOutputText(answer.contentBlocks).trim().length > 0 ? undefined : NO_ANSWER_MESSAGE,
  );
}
