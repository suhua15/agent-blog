'use client';

import { Bot, Loader2 } from 'lucide-react';
import AskComposer from '@/components/ask/dialog/AskComposer';
import AskScrollToBottomButton from '@/components/ask/conversation/AskScrollToBottomButton';
import AskMessageItemView from '@/components/ask/conversation/ui/AskMessageItemView';
import type { StickToBottomHandles } from '@/components/ask/hooks/useStickToBottom';
import type { ContextUsage } from '@/agent/context/contextUsage';
import type { ConsoleSessionItem } from '../types';
import styles from '../../index.module.css';

interface MessageListViewProps {
  session: ConsoleSessionItem | null;
  isLoadingMessages: boolean;
  isGenerating: boolean;
  input: string;
  /** 发送按钮左侧上下文圆环的数据；不传则不渲染圆环（与 `AskComposer` 的约定一致） */
  contextUsage?: ContextUsage;
  /** 贴底跟随：滚动容器 ref / 是否仍在跟随 / 回到底部（见 useStickToBottom） */
  stickToBottom: StickToBottomHandles;
  onInputChange: (s: string) => void;
  onSend: () => void;
  /** 点失败态提问上的红叹号：重发同一次动作（见 `AskMessageItemView.onRetry`） */
  onRetry: (messageId: string) => void;
  onStop: () => void;
}

export default function MessageListView({
  session,
  isLoadingMessages,
  isGenerating,
  input,
  contextUsage,
  stickToBottom,
  onInputChange,
  onSend,
  onRetry,
  onStop,
}: MessageListViewProps) {
  const lastAssistantId = session ? [...session.messages].reverse().find((m) => m.role === 'assistant')?.id : undefined;
  const { scrollContainerRef, isPinned, scrollToBottom } = stickToBottom;

  /**
   * 占位文案按**当前状态**给（`AskComposer` 只认传进来的那句，措辞是复用方的事）。
   * ⚠️ 控制台**不发选区**（请求体只有 `content`）⇒ 任何状态都不该自称「追问这个引用」。
   */
  const placeholder = session
    ? '继续追问这段对话或输入新问题（Shift + Enter 换行）...'
    : '输入新问题，开始一段新对话（Shift + Enter 换行）...';

  return (
    <>
      {/* 消息滚动流：滚动容器就是本节点，贴底跟随要读它的 scrollTop/scrollHeight */}
      <div className={styles.messageScrollArea} ref={scrollContainerRef}>
        {isLoadingMessages ? (
          <div className={styles.welcomeBanner}>
            <div className={styles.welcomeTitle}>
              <Loader2 size={16} className="animate-spin" />
              <span>正在加载会话详情...</span>
            </div>
          </div>
        ) : !session || session.messages.length === 0 ? (
          <div className={styles.welcomeBanner}>
            <div className={styles.welcomeTitle}>
              <Bot size={18} />
              <span>开始与 AI 助手对话</span>
            </div>
            <div className={styles.welcomeText}>
              这里是你的专属文章与全站问答控制台。你可以直接在下方输入任何技术疑问，也可以随时返回文章划词提问。
            </div>
          </div>
        ) : null}

        {session?.messages.map((msg) => (
          <AskMessageItemView
            key={msg.id}
            // 直接透传：它本来就是 `AskMessageItem`（联合）；手工重拼一张字段表只会漏字段
            msg={msg}
            steps={msg.role === 'assistant' ? msg.steps : undefined}
            isGenerating={isGenerating}
            isLast={msg.id === lastAssistantId}
            onRetry={onRetry}
          />
        ))}
        <div />
        {!isPinned && <AskScrollToBottomButton onScrollToBottom={scrollToBottom} />}
      </div>

      {/* 底部输入区：直接复用公共 `AskComposer`（输入框 / 字数计数 / 上下文圆环 / 发送·停止
          都在那里），控制台只给占位文案与上下文用量数据 —— 别再自己抄一份 textarea + 按钮 */}
      <AskComposer
        value={input}
        onValueChange={onInputChange}
        onSend={onSend}
        onStop={onStop}
        isGenerating={isGenerating}
        placeholder={placeholder}
        contextUsage={contextUsage}
      />
    </>
  );
}
