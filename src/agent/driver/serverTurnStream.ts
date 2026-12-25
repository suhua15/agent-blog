import { runAgentLoop } from '@/agent/loop/agentLoop';
import { runSummaryCompaction, type SummaryCompactionOutcome } from '@/agent/driver/summaryCompaction';
import { loadSessionEvents } from '@/agent/session/readModels';
import { createLoopDriver } from '@/agent/driver/loopDriver';
import { formatNDJSON, type TurnFrame } from '@/agent/stream/frames';
import type { LoopDriver } from '@/agent/driver/loopDriver';
import type { CreateServerTurnStreamParams } from '@/agent/types';

/**
 * **服务端循环流**：这里只做帧编码 / 中断接线 / 保证关流 —— 关轮、结清、放闸、尾帧都在驱动的 `endTurn` 里
 *
 * 分层是「流 → 调驱动 → 开循环」，由外向内：内核**零 IO**（只认识注入的驱动）⇒ 它在最内；驱动是唯一的 IO 边界、
 * 要持有输出通道 ⇒ 它在中间；流就是那条通道本身 ⇒ 只能在最外层（循环的产出与整轮的生命周期都从它出去）。
 */
export function createServerTurnStream(params: CreateServerTurnStreamParams): ReadableStream {
  const encoder = new TextEncoder();
  const upstreamController = new AbortController();
  let clientGone = false;

  const onClientGone = () => {
    clientGone = true;
    upstreamController.abort();
  };
  const disposeAbortListener = () => params.requestSignal.removeEventListener('abort', onClientGone);
  params.requestSignal.addEventListener('abort', onClientGone);
  if (params.requestSignal.aborted) onClientGone();

  return new ReadableStream({
    async start(controller) {
      // NDJSON 编码 + clientGone 守卫（HTTP 断了就不再 enqueue）
      function sendFrame(frame: TurnFrame): void {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(formatNDJSON(frame)));
        } catch {
          clientGone = true;
        }
      }

      function closeStream(): void {
        try {
          controller.close();
        } catch {
          // 流已关闭 / 已取消
        }
      }

      // 驱动 = 八方法的装配处（内核零 IO）；这一层只管帧与流，收尾在驱动的 `endTurn` 里
      const driver = createLoopDriver({ ...params, io: { sendFrame, closeStream } });

      // 先发 meta 帧（模型元信息）：客户端据此展示「AI 正在用 xxx 回答」
      sendFrame({
        type: 'meta',
        sessionId: params.sessionId,
        model: params.channel.model.apiModel,
        displayName: params.channel.model.displayName,
      });

      try {
        // 手动 `/compact`：不跑循环、不裁剪 —— 摘要一次并回一句结果，然后照常收尾
        if (params.manualCompact) {
          await runManualCompact({ params, driver, sendFrame, signal: upstreamController.signal });
          return;
        }

        // 启动循环
        await runAgentLoop({
          driver,
          turn: params.turn,
          // 循环会往里追加 assistant / tool 消息，别改调用方那份数组
          messages: [...params.messages],
          signal: upstreamController.signal,
          // 预算护栏交给驱动的**每步闸**（§11.2）：内核那条按 raw 累计判，命中缓存的输入会被重复计入，
          // 一个长会话第 2 步就被掐死 —— 多步会静默退化成单跳
          tokenBudget: null,
          onEvent: driver.handleEvent,
        });
      } catch (error) {
        // 收尾（事件行 + 尾帧 + 放闸）已经由 lifecycle 的 `endTurn` 做完；这里再抛只会把已经
        // 发出去的流切成 errored —— 客户端连 done/error 帧都读不到
        console.error('[Ask Loop Turn Failed]', error);
      } finally {
        disposeAbortListener();
        closeStream();
      }
    },

    // 客户端断开的兜底（框架在 TCP 连接关闭时调）：与 request.signal.abort 并行，靠循环的中断检查收尾
    cancel() {
      onClientGone();
      disposeAbortListener();
    },
  });
}

/**
 * 手动 `/compact` 的整条动作：摘要一次 → 写回复并推 delta → 收尾（关轮 / 结清 / 放闸 / 尾帧）
 *
 * 不判水位、不裁剪：用户显式按了，就压「当前轮之前」的全部行；失败也照样回一句可读的结果。
 */
async function runManualCompact(args: {
  params: CreateServerTurnStreamParams;
  driver: LoopDriver;
  sendFrame: (frame: TurnFrame) => void;
  signal: AbortSignal;
}): Promise<void> {
  const { params, driver, sendFrame, signal } = args;
  let reason: 'completed' | 'aborted' | 'error' = 'completed';
  let errorCode: string | null = null;

  // 摘要是一次模型调用，十几秒里没有任何增量：先把「在等什么」说出来，别让界面只剩光标闪
  sendFrame({ type: 'status', text: '正在压缩对话记录…' });

  try {
    const outcome = await runSummaryCompaction({
      userId: params.userId,
      period: params.period,
      guestDayKey: params.guestDayKey,
      reservationId: params.reservation.reservationId,
      channel: params.channel,
      sessionId: params.sessionId,
      turn: params.turn,
      triggerRatio: params.config.compaction.triggerRatio,
      summaryMaxTokens: params.config.compaction.summaryMaxTokens,
      articleTitle: params.articleTitle,
      config: params.config,
      events: await loadSessionEvents(params.sessionId),
      signal,
    });

    if (outcome.status === 'aborted') {
      reason = 'aborted';
      // 中断不写 assistant 回复（没压成，没有可回的话），但要告知「这一次已经计费」——
      // 走 `app/notice`：它不是模型说的话，也不进后续装配
      await driver.recordNotice(abortedNoticeText(outcome.billedTokens));
    } else {
      const text = compactReplyText(outcome);
      await driver.recordCompactReply(text);
      sendFrame({ type: 'delta', text, channel: 'text', stepIndex: 0 });
    }
  } catch (error) {
    console.error('[Ask Compact Failed]', error);
    reason = 'error';
    errorCode = 'compact_failed';
  }

  await driver.endTurn({ turn: params.turn, reason, errorCode, stopMessage: null });
}

/** 中断时的那条界面提示：把「已经花了多少」说清楚，同时说明历史没动 */
function abortedNoticeText(billedTokens: number): string {
  return billedTokens > 0
    ? `已中断压缩，本次调用已计入额度（${billedTokens} tokens）；历史记录未改动。`
    : '已中断压缩；历史记录未改动。';
}

/** `/compact` 的回复文案：与审计行同源，不把「失败」说成「已经压好了」 */
function compactReplyText(outcome: SummaryCompactionOutcome): string {
  switch (outcome.status) {
    case 'ok':
      return `已压缩 ${outcome.summarizedTurns} 轮对话${outcome.truncated ? '（纪要较长，末尾可能被截断）' : ''}。`;
    case 'skipped':
      return outcome.reason === 'quota' ? '本周期剩余额度不足，本次没有压缩。' : '没有可压缩的内容。';
    case 'failed':
      return outcome.billedTokens > 0
        ? `压缩失败（本次调用已计入额度 ${outcome.billedTokens} tokens），稍后可以再发一次 \`/compact\` 重试。`
        : '压缩失败，稍后可以再发一次 `/compact` 重试。';
    case 'aborted':
      return '';
  }
}
