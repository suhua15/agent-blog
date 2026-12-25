'use client';

import { useCallback, useMemo } from 'react';
import { AlertCircle } from 'lucide-react';
import AskCostDetailPanel from '@/components/ask/dialog/AskCostDetailPanel';
import { useContextUsage } from '@/components/ask/conversation/hooks/useContextUsage';
import { useConsoleSessions } from './askConsole/hooks/useConsoleSessions';
import { handleRetryCore, handleSendCore, type HandleSendContext } from './askConsole/services/handleSend';
import SessionSidebar from './askConsole/ui/SessionSidebar';
import ChatHeader from './askConsole/ui/ChatHeader';
import MessageListView from './askConsole/ui/MessageListView';
import DeleteSessionModal from './askConsole/ui/DeleteSessionModal';
import styles from './index.module.css';

export type { ConsoleSessionItem, ConsoleMessageItem, QuotaData } from './askConsole/types';

export default function MyAskManager() {
  const sessionsState = useConsoleSessions();

  const { activeSession, isGenerating, showCostDetail, reversedAssistantAtoms } = sessionsState;

  // 上下文用量（发送按钮左侧的小圆环）：与划词弹窗**同一份**装配规则与同一个 hook，
  // 否则控制台的圆环会和弹窗给出不同的数字（而两处讨论的是同一份上下文）。
  const contextUsage = useContextUsage({
    baselineTokens: sessionsState.quota.conversationBaselineTokens,
    draft: sessionsState.input,
    // 控制台没有「本轮选区」这个输入，会话上存的那一对就是它的选区。
    turnQuote: activeSession?.quote,
    turnHeading: activeSession?.heading,
    // 圆环分母 = 会话预算（与弹窗同一份口径）；不再是「本轮模型代号 → 查窗口」
    sessionBudgetTokens: sessionsState.quota.sessionBudgetTokens,
    // 固定数与信封开销同源下发（提示词与封装规则只在服务端）
    systemPromptTokens: sessionsState.quota.systemPromptTokens,
    toolTokens: sessionsState.quota.toolTokens,
    turnEnvelopeTokens: sessionsState.quota.turnEnvelopeTokens,
  });

  // 发送上下文：新发送与重试**逐字相同**（只差「键是谁铸的、屏幕上有没有那条提问」），
  // 抽成一个对象免得两处各写一份而漂移
  const sendContext: HandleSendContext = useMemo(
    () => ({
      input: sessionsState.input,
      isGenerating: sessionsState.isGenerating,
      activeSession: activeSession
        ? {
            id: activeSession.id,
            messages: activeSession.messages,
          }
        : null,
      ensureActiveSession: sessionsState.ensureActiveSession,
      markSessionAccepted: sessionsState.markSessionAccepted,
      reloadSessionMessages: sessionsState.loadSessionMessages,
      appendMessages: sessionsState.appendMessages,
      removeMessages: sessionsState.removeMessages,
      setMessageSend: sessionsState.setMessageSend,
      setInput: sessionsState.setInput,
      setIsGenerating: sessionsState.setIsGenerating,
      registerAbortController: sessionsState.registerAbortController,
      appendDelta: sessionsState.appendDelta,
      setMessageAtom: sessionsState.setMessageAtom,
      setMessageModel: sessionsState.setMessageModel,
      appendMessageContent: sessionsState.appendMessageContent,
      fetchQuota: sessionsState.fetchQuota,
      showToast: sessionsState.showToast,
      markExhausted: sessionsState.markExhausted,
      quota: sessionsState.quota,
    }),
    [sessionsState, activeSession],
  );

  // 发送消息 → 委托给 handleSendCore service
  const handleSend = useCallback(() => {
    // 主动提问 = 明确要看新回答：无论此前是否脱钩，先把列表拉回底部并恢复跟随。
    // 放在发送之前是刻意的：它内部先铸/取会话身份（同步），新消息渲染出来时才不会把视线“甩”一下。
    sessionsState.stickToBottom.scrollToBottom();
    void handleSendCore(sendContext);
  }, [sendContext, sessionsState.stickToBottom]);

  /** 点失败气泡上的红叹号 → 委托给 handleRetryCore（重发同一次动作，见那里的说明） */
  const handleRetry = useCallback(
    (messageId: string) => {
      sessionsState.stickToBottom.scrollToBottom();
      void handleRetryCore(sendContext, messageId);
    },
    [sendContext, sessionsState.stickToBottom],
  );

  return (
    <div className={styles.container}>
      {/* 左侧会话侧边栏 */}
      <SessionSidebar
        visibleSessions={sessionsState.visibleSessions}
        activeSessionId={sessionsState.activeSessionId}
        isLoadingSessions={sessionsState.isLoadingSessions}
        pageNum={sessionsState.pageNum}
        total={sessionsState.total}
        searchQuery={sessionsState.searchQuery}
        quota={sessionsState.quota}
        quotaPercent={sessionsState.quotaPercent}
        onBeginNewConversation={sessionsState.beginNewConversation}
        onSearchChange={sessionsState.setSearchQuery}
        onSelectSession={sessionsState.selectSession}
        onOpenDelete={sessionsState.openDeleteModal}
        onChangePage={sessionsState.goToPage}
      />

      {/* 右侧主对话区 */}
      <main className={styles.mainChat}>
        {/* 顶部上下文栏 */}
        <ChatHeader session={activeSession} />

        {/* 选区引用不再在顶部通栏展示：与前台一致，它随**每一轮提问**进气泡
            （控制台的映射同样补了 `selectionQuote`，见 `askConsole/utils.ts`）。 */}

        {/* 消息滚动流 + 底部输入区 */}
        <MessageListView
          session={activeSession}
          isLoadingMessages={sessionsState.isLoadingMessages}
          isGenerating={isGenerating}
          input={sessionsState.input}
          contextUsage={contextUsage}
          stickToBottom={sessionsState.stickToBottom}
          onInputChange={sessionsState.setInput}
          onSend={handleSend}
          onRetry={handleRetry}
          onStop={sessionsState.stopGenerating}
        />

        {/* 费用明细底栏 */}
        <div className={styles.quotaBar}>
          <div className={styles.quotaLeft}>
            <button
              type="button"
              className={`${styles.costDetailToggle} ${showCostDetail ? styles.costDetailToggleActive : ''}`}
              onClick={() => sessionsState.setShowCostDetail(!showCostDetail)}
            >
              费用明细 {reversedAssistantAtoms.length > 0 && `(${reversedAssistantAtoms.length})`}{' '}
              {showCostDetail ? '▴' : '▾'}
            </button>
          </div>

          <div className={styles.quotaCenter}>
            <span>当前会话消耗:</span>
            <span className={styles.sessionTokensSum}>{activeSession?.totalTokens.toLocaleString() || 0} tokens</span>
          </div>
        </div>

        {/* 费用明细面板 */}
        {showCostDetail && <AskCostDetailPanel items={reversedAssistantAtoms} title="// 本会话花费明细" />}
      </main>

      {/* 删除会话确认弹窗 */}
      <DeleteSessionModal
        open={sessionsState.deleteModalOpen}
        session={sessionsState.targetSession}
        onClose={sessionsState.closeDeleteModal}
        onConfirm={sessionsState.deleteSession}
      />

      {/* Toast 提示 */}
      {sessionsState.toast && (
        <div className={styles.toast}>
          <AlertCircle size={15} />
          <span>{sessionsState.toast}</span>
        </div>
      )}
    </div>
  );
}
