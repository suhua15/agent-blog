'use client';

import styles from '../index.module.css';
import type { AskMessageItem } from '../types';
import AskScrollToBottomButton from '../AskScrollToBottomButton';
import type { StickToBottomHandles } from '../../hooks/useStickToBottom';
import AskMessageItemView from './AskMessageItemView';

interface AskMessageListProps {
  messages: AskMessageItem[];
  isGenerating: boolean;
  onNavigateHeading?: (heading: string) => void;
  /** 点失败态提问上的红叹号：重发同一次动作（见 `AskMessageItemView.onRetry`） */
  onRetry?: (messageId: string) => void;
  /** 贴底跟随：滚动容器 ref / 是否仍在跟随 / 回到底部（见 useStickToBottom） */
  stickToBottom: StickToBottomHandles;
}

/**
 * 问答消息流列表容器：
 * - 纯容器，内部消息气泡直接委托给公共的 AskMessageItemView
 * - 滚动容器就是本组件的根节点：贴底跟随要读它的 scrollTop/scrollHeight，
 *   所以 `scrollContainerRef` 挂在这里，而不是挂在某个末尾哨兵上
 */
export default function AskMessageList({
  messages,
  isGenerating,
  onNavigateHeading,
  onRetry,
  stickToBottom,
}: AskMessageListProps) {
  const lastId = messages[messages.length - 1]?.id;
  const { scrollContainerRef, isPinned, scrollToBottom } = stickToBottom;

  return (
    <div className={styles.messageList} ref={scrollContainerRef}>
      {messages.map((msg) => (
        <AskMessageItemView
          key={msg.id}
          msg={msg}
          isGenerating={isGenerating}
          isLast={msg.id === lastId}
          onNavigateHeading={onNavigateHeading}
          onRetry={onRetry}
          steps={msg.role === 'assistant' ? msg.steps : undefined}
        />
      ))}
      {/* 末尾留白：最后一条消息与输入区之间留一节空隙，滚到底时不至于贴着输入区 */}
      <div />
      {!isPinned && <AskScrollToBottomButton onScrollToBottom={scrollToBottom} />}
    </div>
  );
}
