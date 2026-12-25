/**
 * 端到端评测的开轮封装：装配消息 → 量输入 → 路由模型 → openTurn。
 * 只服务 eval/e2e，不改变生产 `handleAskStream` 的编排。
 */
import { buildTurnSelectionPayload } from '@/agent/prompt/prompt';
import { buildChatMessages } from '@/agent/context/chatMessages';
import { createClientGeneratedId } from '@/agent/events/steps';
import { measureTurnInput } from '@/agent/turns/usage';
import { toPeriodKey } from '@/agent/quota/periodKey';
import { routeTurnModel } from '@/agent/turns/turnModel';
import { openTurn, type TurnOpeningResult } from '@/agent/turns/turnOpening';
import type { FreeBudgetConfig } from '@/agent/quota/budgetSettings';
import type { ModelRouteResult } from '@/agent/types';
import type { LoopMessage } from '@/agent/loop/agentLoop';
import type { EventSelection } from '@/agent/events/sessionEvents';

export interface EvalTurnInput {
  userId: string;
  role: string;
  sessionId: string;
  article: { id: string; slug: string; title: string };
  selection: { quote: string | null; heading: string | null };
  question: string;
  config: FreeBudgetConfig;
}

export interface EvalTurnOpening {
  opened: TurnOpeningResult;
  routing: ModelRouteResult;
  envelopeSeed: string;
  messages: LoopMessage[];
  systemPrompt: string;
  turnPayload: string | null;
  period: string;
  fallbackInputTokens: number;
}

/** 开一轮评测：与生产同一条装配与开轮路径，只是不经过 HTTP */
export async function openEvalTurn(input: EvalTurnInput): Promise<EvalTurnOpening> {
  const envelopeSeed = createClientGeneratedId();
  const turnPayload = buildTurnSelectionPayload({
    quote: input.selection.quote ?? undefined,
    heading: input.selection.heading ?? undefined,
  });
  const userSelection: EventSelection | null =
    input.selection.quote === null
      ? null
      : { quote: input.selection.quote, heading: input.selection.heading };

  const { messages, systemPrompt } = await buildChatMessages(
    { id: input.sessionId, articleTitle: input.article.title, articleId: input.article.id, envelopeSeed },
    input.question,
    turnPayload,
  );
  const inputMeasure = measureTurnInput(messages, input.config.costModel);
  const period = toPeriodKey(Date.now(), input.config.periodLength);

  const routing = await routeTurnModel({
    fallbackInputTokens: inputMeasure.typicalTokens,
    config: input.config,
    pinnedModelId: null,
  });
  if (routing instanceof Response) {
    throw new Error(`模型路由失败：${routing.status} ${await routing.text()}`);
  }

  const opened = await openTurn({
    userId: input.userId,
    role: input.role,
    sessionId: input.sessionId,
    envelopeSeed,
    newSession: {
      articleId: input.article.id,
      articleSlug: input.article.slug,
      articleTitle: input.article.title,
    },
    sessionSelection: { quote: input.selection.quote, heading: input.selection.heading },
    userMessageId: createClientGeneratedId(),
    userPrompt: input.question,
    userSelection,
    turnPayload,
    systemPrompt,
    clientRequestId: null,
    inputReservationChars: inputMeasure.reservationChars,
    defaultMaxOutput: input.config.answerMaxOutputTokens,
    config: input.config,
    period,
  });

  return {
    opened,
    routing,
    envelopeSeed,
    messages,
    systemPrompt,
    turnPayload,
    period,
    fallbackInputTokens: inputMeasure.typicalTokens,
  };
}
