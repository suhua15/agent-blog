'use client';

import type { ConsoleMessageItem, QuotaData } from '../types';
import type { StreamUsageAtom } from '@/agent/prompt/prompt';
import type { AskUserSendState } from '@/components/ask/conversation/types';
import {
  createClientRequestId,
  streamServerTurn,
} from '@/components/ask/conversation/services/streamServerTurn';

/** handleSend / handleRetry 依赖的 useConsoleSessions actions 子集 */
export interface HandleSendContext {
  input: string;
  isGenerating: boolean;
  activeSession: {
    id: string;
    messages: ConsoleMessageItem[];
  } | null;

  // 会话身份（铸 / 受理）与列表对齐
  ensureActiveSession: (text: string) => string;
  /** 本轮真的被受理了 ⇒ 这条会话不再是「未发出」的占位（首轮时顺带重取第 1 页，见实现） */
  markSessionAccepted: (sessionId: string) => void;
  /** 强制重拉这条会话的消息流（`duplicate_request` 的「撤 + 回灌」出口） */
  reloadSessionMessages: (sessionId: string) => void;

  // 状态写入
  appendMessages: (sessionId: string, userMsg: ConsoleMessageItem, aiPlaceholder: ConsoleMessageItem) => void;
  /** 撤掉刚乐观插入的消息（`duplicate_request` / `session_busy` 的出口：本地这一对不是真实的一轮） */
  removeMessages: (sessionId: string, messageIds: string[]) => void;
  /** 覆盖某条提问的发送态（灰圈 → 淡出 / 红叹号，见 `AskUserSendState`） */
  setMessageSend: (sessionId: string, messageId: string, send: AskUserSendState) => void;
  setInput: (s: string) => void;
  setIsGenerating: (b: boolean) => void;
  registerAbortController: (c: AbortController) => void;

  // 流式回调
  appendDelta: (sessionId: string, messageId: string, delta: string) => void;
  setMessageAtom: (sessionId: string, messageId: string, atom: StreamUsageAtom) => void;
  setMessageModel: (sessionId: string, messageId: string, model: string) => void;
  /** 在消息内容末尾追加文本（函数式更新，规避陈旧闭包导致的整段覆盖） */
  appendMessageContent: (sessionId: string, messageId: string, suffix: string) => void;

  // 配额刷新 + Toast
  fetchQuota: (sessionId?: string) => Promise<void>;
  showToast: (msg: string) => void;
  /** 被服务端以「额度耗尽」拒掉之后本地降档（与划词弹窗的 `markExhausted` 同一动作） */
  markExhausted: () => void;
  /** 发送前的本地额度预检用（只读这两个字段，与划词弹窗同一判据） */
  quota: Pick<QuotaData, 'isExhausted' | 'remainingTokens'>;
}

/** 一次发送动作的全部输入：新发送与重试只差「键是谁铸的、屏幕上有没有那条提问」 */
interface ConsoleTurn {
  sessionId: string;
  /** 本次发送动作的幂等键（P0-5）：重试必须复用 */
  requestId: string;
  text: string;
  userMessageId: string;
  assistantMessageId: string;
}

/**
 * 控制台发送消息的核心逻辑
 * - 只有免费路径：复用 conversation 的 `streamServerTurn`，零重复实现
 */
export async function handleSendCore(ctx: HandleSendContext): Promise<void> {
  const text = ctx.input.trim();
  if (!text || ctx.isGenerating) return;

  // 额度已耗尽**不发起**：否则会先铸一条身份、插一条乐观会话项，再被服务端的开轮事务拒掉
  // （与划词弹窗 `handleSend` 同一判据；权威闸在服务端的额度准入里）
  if (ctx.quota.isExhausted || ctx.quota.remainingTokens <= 0) {
    ctx.showToast('问答额度已用尽，请等待下一周期重置');
    return;
  }

  // 1. 取/铸会话身份（同步、**不发请求**）：一轮被拒时身份**留着**，那条提问要挂在它上面等重试
  const sessionId = ctx.ensureActiveSession(text);

  const count = Date.now();
  const requestId = createClientRequestId();
  const userMessageId = `usr_${count}`;
  const assistantMessageId = `ai_${count}`;

  // 2. 乐观更新：提问上屏即「发送中」（灰圈只认服务端受理了没有，不认第一个帧）
  ctx.appendMessages(
    sessionId,
    { id: userMessageId, role: 'user', content: text, timeStr: '刚刚', send: { requestId, state: 'sending' } },
    { id: assistantMessageId, role: 'assistant', content: '', timeStr: '刚刚', model: '免费模型流式生成' },
  );
  ctx.setInput('');

  await runTurn(ctx, { sessionId, requestId, text, userMessageId, assistantMessageId });
}

/**
 * 点失败气泡上的红叹号：**重发同一次动作** —— 同一个请求键（服务端据此认「还是那一次」）、
 * 同一条会话；只有改了内容再发才是新动作（新键）。
 */
export async function handleRetryCore(ctx: HandleSendContext, messageId: string): Promise<void> {
  if (ctx.isGenerating || !ctx.activeSession) return;

  const target = ctx.activeSession.messages.find((msg) => msg.id === messageId);
  if (!target || target.role !== 'user' || target.send?.state !== 'failed' || !target.send.retryable) return;

  if (ctx.quota.isExhausted || ctx.quota.remainingTokens <= 0) {
    ctx.showToast('问答额度已用尽，请等待下一周期重置');
    return;
  }

  const requestId = target.send.requestId;
  const sessionId = ctx.activeSession.id;
  const assistantMessageId = `ai_${Date.now()}`;

  // 重试把它**重新排到末尾**：服务端会把这一轮写在日志最后，同屏顺序必须与刷新后一致
  ctx.removeMessages(sessionId, [messageId]);
  ctx.appendMessages(
    sessionId,
    { ...target, send: { requestId, state: 'sending' } },
    { id: assistantMessageId, role: 'assistant', content: '', timeStr: '刚刚', model: '免费模型流式生成' },
  );

  await runTurn(ctx, { sessionId, requestId, text: target.content, userMessageId: messageId, assistantMessageId });
}

/**
 * 跑一轮：发流 → 按「服务端受理了没有」分流（判据 = HTTP 200 到达 = 开轮事务已提交）。
 * 没受理 ⇒ 撤掉空助手占位、提问挂失败态（可重试）；受理后出问题 ⇒ 半轮，只追加提示。
 */
async function runTurn(ctx: HandleSendContext, turn: ConsoleTurn): Promise<void> {
  ctx.setIsGenerating(true);

  const abortController = new AbortController();
  ctx.registerAbortController(abortController);
  /** 服务端受理过没有：中止 / 网络异常落在哪一边，全靠它分 */
  let accepted = false;
  /** `duplicate_request` 的出口：撤完本地那一对还要**回灌**，但那必须等生成中标志落回之后 */
  let needsReload = false;

  /** 这一轮没落库：提问气泡转失败态（空助手占位撤掉，它不会再长出回答） */
  const markSendFailed = (reason: string, retryable: boolean) => {
    ctx.removeMessages(turn.sessionId, [turn.assistantMessageId]);
    ctx.setMessageSend(turn.sessionId, turn.userMessageId, {
      requestId: turn.requestId,
      state: 'failed',
      reason,
      retryable,
    });
  };

  try {
    await streamServerTurn({
      sessionId: turn.sessionId,
      text: turn.text,
      clientRequestId: turn.requestId,
      signal: abortController.signal,
      onAccepted: () => {
        accepted = true;
        // 受理 = 首轮那条会话行已经建出来了：侧栏的「未发出」占位换回真条目（对齐交给重取第 1 页）
        // 首轮那条会话行已经建出来了 ⇒ 侧栏的「未发出」占位换回真条目（重取第 1 页由这个动作负责）
        ctx.markSessionAccepted(turn.sessionId);
        ctx.setMessageSend(turn.sessionId, turn.userMessageId, { requestId: turn.requestId, state: 'sent' });
      },
      onMeta: (meta) => {
        ctx.setMessageModel(turn.sessionId, turn.assistantMessageId, meta.displayName || meta.model);
      },
      onDelta: (delta, channel) => {
        // 控制台只拼回答正文：思考增量不进气泡（live 轨迹留给前台对话页）
        if (channel === 'text') ctx.appendDelta(turn.sessionId, turn.assistantMessageId, delta);
      },
      onUsage: (atom) => ctx.setMessageAtom(turn.sessionId, turn.assistantMessageId, atom),
      onQuota: () => ctx.fetchQuota(turn.sessionId),
      onDone: () => {
        /* 控制台模式不依赖 done 帧替换临时 id */
      },
      onRejected: ({ message, code, handling }) => {
        // 「这一次发送动作已经有归宿了」⇒ 本地这一对不是真实的一轮：撤掉 + 回灌（重试复用同一个键之后，多出
        // 「第一发其实已落库、只是响应丢了」这一型，那时真那一轮**不在屏上**）。
        // ⚠️ `session_busy` 不走这里：那一支库里零写入 ⇒ 挂失败态让用户点重试
        if (handling.disposition === 'undo') {
          ctx.removeMessages(turn.sessionId, [turn.userMessageId, turn.assistantMessageId]);
          needsReload = true;
          return;
        }
        // 额度真的耗尽 ⇒ 本地立刻降档，免得下次还发得出去（服务端权威判定不变；刷新额度即恢复）
        if (code === 'quota_exhausted') ctx.markExhausted();
        markSendFailed(message, handling.retryable);
      },
      onError: (msg) => {
        // 已受理之后的错误帧：回答已经有内容了，只能追加提示（半轮，不是发送失败）
        ctx.appendMessageContent(turn.sessionId, turn.assistantMessageId, `\n\n⚠️ ${msg}`);
      },
    });
  } catch (err: unknown) {
    if ((err as Error)?.name === 'AbortError') {
      // 用户主动停止：受理过就是半轮（已收到的内容照留）；没受理就是「这一轮没发出去」，得能重试
      if (!accepted) markSendFailed('已取消：这一轮没有发出去', true);
    } else if (accepted) {
      // 受理之后才崩的（读流失败等）：半轮 —— 在回答气泡上留痕，**不给提问挂红叹号**
      ctx.appendMessageContent(turn.sessionId, turn.assistantMessageId, '\n\n⚠️ 连接中断，回答可能不完整');
    } else {
      // 网络层异常（连响应都没拿到）⇒ 受理与否**未知**：挂失败态让用户点重试 ——
      // 复用同一个键会把这件事问清楚（真受理过 ⇒ 服务端回 duplicate_request ⇒ 走上面的回灌）
      // ⚠️ 不透传 `err.message`：浏览器给的是英文（`TypeError: Failed to fetch`），界面只说中文
      markSendFailed('网络中断，请检查网络或配置', true);
    }
  } finally {
    ctx.setIsGenerating(false);
    ctx.fetchQuota(turn.sessionId);
    if (needsReload) ctx.reloadSessionMessages(turn.sessionId);
  }
}
