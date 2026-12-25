'use client';

import { useState, useRef, useEffect, useCallback, useImperativeHandle } from 'react';
import type { Ref } from 'react';
import Link from 'next/link';
import { AlertCircle } from 'lucide-react';
import AskLoginGuide from '../auth/AskLoginGuide';
import AskCostDetailPanel from '../dialog/AskCostDetailPanel';
import { useStickToBottom } from '../hooks/useStickToBottom';
import styles from './index.module.css';

import type { AskConversationHandle, AskConversationProps } from './types';
export type { AskMessageItem, QuotaState, AskConversationProps, AskConversationHandle } from './types';

import { nextMessageId } from './constants';
import { MANUAL_COMPACT_COMMAND } from '@/agent/manualCompactCommand';
import { useAskQuota } from './hooks/useAskQuota';
import { useAskSession } from './hooks/useAskSession';
import { useAskMessages } from './hooks/useAskMessages';
import { useContextUsage } from './hooks/useContextUsage';
import { createClientRequestId, streamServerTurn } from './services/streamServerTurn';
import { clearPendingSend, readPendingSend, writePendingSend } from './services/pendingSend';
import AskModeBar from './ui/AskModeBar';
import AskMessageList from './ui/AskMessageList';
import AskSuggestionChips from './ui/AskSuggestionChips';
import AskInputArea from './ui/AskInputArea';
import AskQuotaBar from './ui/AskQuotaBar';

/** 一次发送动作的全部输入：新发送与重试只差「键是谁铸的、屏幕上有没有那条提问」 */
interface OutgoingTurn {
  sessionId: string;
  /** 本次发送动作的幂等键（P0-5）：重试必须复用，改内容再发才是新动作 */
  requestId: string;
  text: string;
  quote?: string | null;
  heading?: string | null;
  articleId?: string;
  /** 这一轮提问的消息项 id（重试时它就是屏幕上那条失败气泡，沿用同一个 id） */
  userMessageId: string;
  assistantMessageId: string;
}

/**
 * 「本次页面生命周期里已经认领过刷新影子」—— 从「历史问答」挑一条会话会把本组件**重挂载**
 * （`AskDialog` 用 `resumeKey` 当 key），认领必须只发生一次：否则那一次重挂载会把用户刚选中的
 * 会话又拽回影子里那条身份上。模块级（与 `constants.ts` 的消息序号同一形态）。
 */
let pendingRestoreConsumed = false;

/**
 * 中断后补读会话的等待：服务端在中断之后才写审计行与「已计入额度」提示，
 * 这段等待是给那次收尾写库留时间（通常是同一个请求的收尾批，<200ms）
 */
const ABORT_RELOAD_DELAY_MS = 800;

export default function AskConversation({
  quote,
  articleSlug,
  heading,
  articleId,
  onNavigateHeading,
  onSelectionConsumed,
  isActive = true,
  sessionId,
  onSessionCreated,
  restorePendingSend = false,
  ref,
}: AskConversationProps & { ref?: Ref<AskConversationHandle> }) {
  // ===== Hooks =====
  const { quota, authRequired, refreshQuota, updateFromQuotaFrame, markExhausted } = useAskQuota(sessionId ?? null);
  // 只取「懒创建」与「来源断言」两件 prop 推不出来的事；会话 ID 本体直接用 prop（唯一名字）
  const { ensureSession, isSessionCreatedHere } = useAskSession({ sessionId, onSessionCreated });
  // ===== 本地状态 =====
  const [input, setInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [showCostDetail, setShowCostDetail] = useState(false);

  const {
    messages,
    assistantAtoms,
    reversedAssistantAtoms,
    appendMessage,
    appendDelta,
    upsertStep,
    setStatus,
    settleSteps,
    setAtom,
    setModel,
    appendToContent,
    markOutcome,
    replaceId,
    setMessages,
    reloadMessages,
  } = useAskMessages({
    sessionId,
    isGenerating,
    isSessionCreatedHere,
  });

  const contextUsage = useContextUsage({
    // 历史段用服务端下发的模型视图基线（压缩后界面仍显示全部轮，不能按界面消息累加）
    baselineTokens: quota.conversationBaselineTokens,
    draft: input,
    // 本轮选区（弹窗顶部的引用条就是它）：进当轮消息的前缀块，不进 system prompt
    turnQuote: quote,
    turnHeading: heading,
    // 圆环分母 = 会话预算（由 `/api/ask/quota` 下发）—— 不再是模型窗口
    sessionBudgetTokens: quota.sessionBudgetTokens,
    // 固定数与信封开销都是下发的真值（服务端才持有提示词与封装规则；系统提示词含「当前文章」标题）
    systemPromptTokens: quota.systemPromptTokens,
    toolTokens: quota.toolTokens,
    turnEnvelopeTokens: quota.turnEnvelopeTokens,
  });

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  /** 中断后补读会话的一次性定时器（服务端在中断之后才写审计行与提示，见 `scheduleAbortReload`） */
  const abortReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 贴底跟随（滚动到底部）。
  // `enabled` 传 isActive：外层用 CSS 隐藏本组件时滚动是空操作，
  // 切回可见的那一刻需要补一次贴底，否则用户停在旧位置、看不到新 streaming 出来的内容。
  // 用户向上翻读会脱钩，此后 AI 继续吐字也不动滚动条，直到他自己滚回最底部 —— 见 useStickToBottom。
  const stickToBottom = useStickToBottom({
    enabled: isActive,
    resetKey: sessionId,
    triggers: [messages, isGenerating],
  });

  // 卸载（关闭弹窗 / 从历史里换到另一条会话）时中断在途请求：让「关闭」与「停止生成」语义一致。
  // 否则弹窗一关，上游仍在继续生成，免费额度照样扣，只是没人再看。
  // 之所以安全：正常结束后 finally 已把 ref 置空，此时这里就是空操作，
  // 绝不会给一条已经答完的回答误打「已中断」；StrictMode 的 mount→cleanup→mount 双调用同理。
  // 注意：切换 Tab 不会再走到这里——外层已改为 CSS 隐藏而非卸载（见 AskDialog）。
  useEffect(
    () => () => {
      abortControllerRef.current?.abort();
      if (abortReloadTimerRef.current) clearTimeout(abortReloadTimerRef.current);
    },
    [],
  );

  /**
   * 刷新恢复：上一次没落库的那条提问还在 `localStorage` 里 —— 还原成末尾一条失败气泡，重试仍用同一个请求键。
   * ⚠️ **只在「从历史打开」那条路上认领**（`restorePendingSend`）：划词打开每次都要是一块新看板；
   * ⚠️ 且要等投影到位、并按正文对账（影子那一轮可能其实落了库，见下面那段）。
   */
  useEffect(() => {
    if (!restorePendingSend) return;
    if (pendingRestoreConsumed) return;
    // 先等这条会话的投影灌进来（空列表 = 还没到）：影子那一轮可能**已经落库**，要看过才知道
    if (messages.length === 0) return;

    const record = readPendingSend(articleId);
    // 影子只回到**它自己那条会话**：别的会话没有它那一轮的痕迹，恢复过去就是凭空造一条提问
    if (!record || record.sessionId !== sessionId) return;
    pendingRestoreConsumed = true;

    // 同正文的提问已经在投影里 ⇒ 那一轮其实落了库（事件行里没有请求键可对账，客户端只能按正文认）：
    // 不重复挂气泡，并把影子作废 —— 它再没有用途（重发只会换回 409）
    if (messages.some((message) => message.role === 'user' && message.content === record.text)) {
      clearPendingSend();
      return;
    }

    appendMessage({
      id: nextMessageId('user'),
      role: 'user',
      content: record.text,
      timeStr: '刚刚',
      selectionQuote: record.quote ?? null,
      selectionHeading: record.heading ?? null,
      send: { requestId: record.requestId, state: 'failed', reason: record.reason, retryable: true },
    });
  }, [articleId, appendMessage, messages, restorePendingSend, sessionId]);

  // ===== 发送消息 =====
  const handleSend = async (textToSend?: string) => {
    const text = (textToSend || input).trim();
    if (!text || isGenerating) return;

    setErrorMessage(null);

    // 检查额度：只给提示，不自动弹任何面板
    // （和预检失败同一原则：别用一张突然盖住对话区的表单打断用户）
    if (quota.isExhausted || quota.remainingTokens <= 0) {
      setErrorMessage('问答额度已用尽，请等待下一周期重置。');
      return;
    }

    // 主动提问 = 明确要看新回答：无论此前是否脱钩，先把列表拉回底部并恢复跟随。
    // 放在插入乐观消息之前是刻意的：列表先归位，新消息渲染出来时才不会把视线“甩”一下。
    //（`ensureSession` 是**同步**的、没有网络往返，这条次序与理由依然成立）
    stickToBottom.scrollToBottom();

    // 取/铸会话身份（同步、**不发请求**）：一轮被拒时身份**留着**，那条提问要挂在它上面等重试
    const resolvedSessionId = ensureSession().sessionId;
    // 本次「发送动作」的幂等键（P0-5）：一次点击铸一个；重发同一次动作（点重试）必须复用它
    const requestId = createClientRequestId();
    const userMessageId = nextMessageId('user');

    appendMessage({
      id: userMessageId,
      role: 'user',
      content: text,
      timeStr: '刚刚',
      // 本轮选区随提问**立刻**上屏（不等落库回读）：气泡里的引用行就靠这两个字段，
      // 少了它，刚发出去的那一轮要等刷新才看得到自己引用了哪一段
      selectionQuote: quote ?? null,
      selectionHeading: heading ?? null,
      // 上屏即「发送中」：灰圈只认服务端受理了没有（HTTP 200），不认第一个帧
      send: { requestId, state: 'sending' },
    });

    // 选区是**一次性**的：它已经挂上这条提问（气泡 + 请求体用的是同一个值），
    // 因此立刻通知外层清空「当前选区」—— 输入框上方的待发选区随之消失。
    // ⚠️ 必须在 `appendMessage` **之后**、且本轮请求用的是外层闭包里的旧值（不受清空影响）。
    onSelectionConsumed?.();
    setInput('');

    await runTurn({
      sessionId: resolvedSessionId,
      requestId,
      text,
      quote,
      heading,
      articleId,
      userMessageId,
      assistantMessageId: nextMessageId('assistant'),
    });
  };

  /**
   * 点失败气泡上的红叹号：**重发同一次动作** —— 同一个请求键（服务端据此认「还是那一次」）、
   * 同一段选区、同一个会话身份；只有改了内容再发才是新动作（新键）。
   */
  const handleRetry = async (messageId: string) => {
    if (isGenerating) return;

    const target = messages.find((msg) => msg.id === messageId);
    if (!target || target.role !== 'user' || target.send?.state !== 'failed' || !target.send.retryable) return;

    setErrorMessage(null);
    if (quota.isExhausted || quota.remainingTokens <= 0) {
      setErrorMessage('问答额度已用尽，请等待下一周期重置。');
      return;
    }

    const requestId = target.send.requestId;
    // 重试把它**重新排到末尾**：服务端会把这一轮写在日志最后，同屏顺序必须与刷新后一致；
    // 它本来就在末尾时这一步是原地不动（常见情形，看不出移动）
    setMessages((prev) => [
      ...prev.filter((msg) => msg.id !== messageId),
      { ...target, send: { requestId, state: 'sending' as const } },
    ]);
    stickToBottom.scrollToBottom();

    await runTurn({
      // 身份沿用：首轮型的那条服务端还没有行，重试进开轮事务时现建
      sessionId: ensureSession().sessionId,
      requestId,
      text: target.content,
      quote: target.selectionQuote,
      heading: target.selectionHeading,
      articleId,
      userMessageId: messageId,
      assistantMessageId: nextMessageId('assistant'),
    });
  };

  /**
   * 跑一轮：上屏助手占位 → 发流 → 按「服务端受理了没有」（HTTP 200 = 开轮事务已提交）分流：
   * 没受理 ⇒ 撤掉空助手占位、提问挂失败态（可重试的留刷新影子）；受理后出问题 ⇒ 半轮
   *（回答气泡上的徽标 / 追加提示），**不给提问挂红叹号**。
   */
  /**
   * 中断后补读一次会话：服务端是在中断**之后**才写审计行与「已计入额度」提示的，
   * 帧又发不出来（浏览器已断开）⇒ 只能等它落库后重读。新一轮已开跑则放弃，别覆盖在流内容。
   */
  const scheduleAbortReload = useCallback(() => {
    if (abortReloadTimerRef.current) clearTimeout(abortReloadTimerRef.current);
    abortReloadTimerRef.current = setTimeout(() => {
      abortReloadTimerRef.current = null;
      if (abortControllerRef.current) return;
      reloadMessages();
    }, ABORT_RELOAD_DELAY_MS);
  }, [reloadMessages]);

  const runTurn = async (turn: OutgoingTurn) => {
    setIsGenerating(true);
    appendMessage({
      id: turn.assistantMessageId,
      role: 'assistant',
      content: '',
      model: 'AI Assistant',
      timeStr: '刚刚',
    });

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    /** 服务端受理过没有：`AbortError` / 网络异常落在哪一边，全靠它分 */
    let accepted = false;
    /** `duplicate_request` 的出口：撤完本地那一对还要**回灌**，但那必须等生成中标志落回之后 */
    let needsReload = false;

    /** 这一轮没落库：提问气泡转失败态，可重试的写刷新影子（无影 = 刷新后不再出现） */
    const markSendFailed = (reason: string, retryable: boolean) => {
      setMessages((prev) =>
        prev
          .filter((msg) => msg.id !== turn.assistantMessageId)
          .map((msg) =>
            msg.id === turn.userMessageId && msg.role === 'user'
              ? { ...msg, send: { requestId: turn.requestId, state: 'failed' as const, reason, retryable } }
              : msg,
          ),
      );

      if (retryable) {
        writePendingSend({
          sessionId: turn.sessionId,
          requestId: turn.requestId,
          text: turn.text,
          quote: turn.quote ?? null,
          heading: turn.heading ?? null,
          articleId: turn.articleId,
          reason,
        });
      } else {
        clearPendingSend();
      }
    };

    try {
      await streamServerTurn({
        sessionId: turn.sessionId,
        text: turn.text,
        // 本次发送动作的幂等键：服务端在发上游之前认领它（P0-5）
        clientRequestId: turn.requestId,
        // 本轮选区：服务端据此定位章节名，并把它落进 `user/message` 的 `selection`
        quote: turn.quote ?? undefined,
        heading: turn.heading ?? undefined,
        // 文章 id：会话行还不存在时（首轮）由它关联文章（列表与检索读那三列）；续聊服务端不读
        articleId: turn.articleId,
        signal: abortController.signal,
        onAccepted: () => {
          accepted = true;
          // 受理 = 这一轮已落库：灰圈淡出，刷新影子随之作废
          clearPendingSend();
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === turn.userMessageId && msg.role === 'user' && msg.send
                ? { ...msg, send: { ...msg.send, state: 'sent' } }
                : msg,
            ),
          );
        },
        onMeta: (meta) => {
          setModel(turn.assistantMessageId, meta.displayName || meta.model);
        },
        onDelta: (d, channel, stepIndex) => appendDelta(turn.assistantMessageId, d, { channel, stepIndex }),
        onStep: (step) => upsertStep(turn.assistantMessageId, step),
        onStatus: (text) => setStatus(turn.assistantMessageId, text),
        onUsage: (a) => setAtom(turn.assistantMessageId, a),
        onQuota: (remaining) => updateFromQuotaFrame(remaining),
        // errorCode 与 messageId 同帧到达（P0-10）：length_truncated 要提示「回答被截断」
        onDone: (realId, errorCode) => {
          // done 帧 = 本轮正常收尾（free 路径没有循环，「答完」就是这个帧）
          setStatus(turn.assistantMessageId, null);
          markOutcome(turn.assistantMessageId, 'ok');
          replaceId(turn.assistantMessageId, realId, errorCode);
        },
        onRejected: ({ message, code, handling }) => {
          // 「这一次发送动作已经有归宿了」⇒ 本地这一对不是真实的一轮：撤掉、不提示，然后**回灌**（重试复用同一个键
          // 之后多出「第一发其实已落库、只是响应丢了」这一型，那时真那一轮**不在屏上**）。
          // ⚠️ `session_busy` 不走这里：那一支库里零写入 ⇒ 挂失败态让用户点重试
          if (handling.disposition === 'undo') {
            setMessages((prev) =>
              prev.filter((msg) => msg.id !== turn.userMessageId && msg.id !== turn.assistantMessageId),
            );
            clearPendingSend();
            needsReload = true;
            return;
          }
          // 额度真的耗尽 ⇒ 本地立刻降档（服务端权威判定不变；刷新额度即恢复）
          if (code === 'quota_exhausted') markExhausted();
          markSendFailed(message, handling.retryable);
        },
        onError: (msg) => {
          // 已受理之后的错误帧：回答已经有内容了，只能追加提示（半轮，不是发送失败）
          setStatus(turn.assistantMessageId, null);
          settleSteps(turn.assistantMessageId, 'error');
          appendToContent(turn.assistantMessageId, `\n\n> ⚠️ **提示**：${msg}`);
        },
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        // 用户主动中止（点停止 / 关弹窗）：受理过就是半轮（保留已收到的内容，只写终局结果）；
        // 没受理就是「这一轮没发出去」—— 那个不能说成中断，得让用户能重试。
        // ⚠️ 不能改用 `messages.find(...)` 拼旧内容：那是点击那一刻的闭包快照，会把已收到的整段抹掉
        setStatus(turn.assistantMessageId, null);
        if (accepted) {
          if (turn.text.trim() === MANUAL_COMPACT_COMMAND) {
            // 手动压缩被中断：不画本地中间态（空占位 + 「已中断」）—— 它没有回答，
            // 提示行稍后由补读补上；先闪一个「已中断」再换成带 token 的提示，是同一件事说两遍
            setMessages((prev) => prev.filter((msg) => msg.id !== turn.assistantMessageId));
          } else {
            markOutcome(turn.assistantMessageId, 'aborted');
          }
          scheduleAbortReload();
        } else {
          markSendFailed('已取消：这一轮没有发出去', true);
        }
      } else if (accepted) {
        // 受理之后才崩的（读流失败等）：半轮 —— 在回答气泡上留痕，**不给提问挂红叹号**
        appendToContent(turn.assistantMessageId, '\n\n> ⚠️ **提示**：连接中断，回答可能不完整');
      } else {
        // 网络层异常（连响应都没拿到）⇒ 受理与否**未知**：挂失败态让用户点重试 ——
        // 复用同一个键会把这件事问清楚（真受理过 ⇒ 服务端回 duplicate_request ⇒ 走上面的回灌）
        console.error('问答请求出错:', err);
        // ⚠️ 不透传 `err.message`：浏览器给的是英文（`TypeError: Failed to fetch`），界面只说中文
        markSendFailed('网络中断，请检查网络或配置', true);
      }
    } finally {
      setIsGenerating(false);
      abortControllerRef.current = null;
      // 显式带本轮会话 id：首轮时闭包里捕获的 prop 还是发送前的空值，不带它就退回「无标题」基准
      refreshQuota(turn.sessionId);
      if (needsReload) reloadMessages();
    }
  };

  const handleStop = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    setIsGenerating(false);
  }, []);

  // 弹窗层的 ESC 要靠它判断「在生成 ⇒ 停止，否则 ⇒ 关闭」
  useImperativeHandle(ref, () => ({ isGenerating: () => isGenerating, stop: handleStop }), [isGenerating, handleStop]);

  // 既没有登录会话、也拿不到游客身份（取不到 IP / 未配密钥）：回到登录引导
  if (authRequired) {
    return <AskLoginGuide articleSlug={articleSlug} />;
  }

  // ===== JSX =====
  return (
    <div className={styles.conversation}>
      {/* 选区引用不再在这里通栏展示：它随**每一轮提问**进气泡（`AskMessageItemView` 的引用行），
          顶部那条会被下一次划词覆盖，历史引用就看不到了。 */}

      {/* 游客状态条：名字 + 剩余额度 + 登录出口；额度用完时换成明确的引导 */}
      {quota.isGuest && (
        <div className={styles.guestBanner}>
          {quota.isExhausted ? (
            <span>游客额度已用完，登录后可继续提问</span>
          ) : (
            <span>
              {quota.guestName ?? '游客'} · 剩余 {quota.remainingTokens.toLocaleString()} token
            </span>
          )}
          <Link href="/login" className={styles.guestLoginLink}>
            登录（每月 200 万）↗
          </Link>
        </div>
      )}

      {/* 模式状态栏 */}
      <AskModeBar remainingTokens={quota.remainingTokens} />

      {/* 错误通知栏：只服务于**发送前的本地预检**（那时还没有任何气泡可挂原因）；
          一轮没落库的原因内联在提问气泡下方，不走这里 */}
      {errorMessage && (
        <div className={styles.errorMessageBanner}>
          <AlertCircle size={14} />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* 主体交互区 */}
      <AskMessageList
        messages={messages}
        isGenerating={isGenerating}
        onNavigateHeading={onNavigateHeading}
        onRetry={handleRetry}
        stickToBottom={stickToBottom}
      />

      <AskSuggestionChips onSend={handleSend} disabled={isGenerating} />

      <AskInputArea
        input={input}
        onInputChange={setInput}
        onSend={() => handleSend()}
        onStop={handleStop}
        isGenerating={isGenerating}
        isQuotaExhausted={quota.isExhausted}
        quote={quote}
        heading={heading}
        onNavigateHeading={onNavigateHeading}
        contextUsage={contextUsage}
      />

      <AskQuotaBar
        quota={quota}
        isGuest={quota.isGuest}
        showCostDetail={showCostDetail}
        assistantAtomCount={assistantAtoms.length}
        onToggleCostDetail={() => setShowCostDetail(!showCostDetail)}
      />

      {showCostDetail && <AskCostDetailPanel items={reversedAssistantAtoms} />}
    </div>
  );
}
