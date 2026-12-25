'use client';

import { Send, Square } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { USER_INPUT_LIMITS } from '@/agent/inputLimits';
import type { ContextUsage } from '@/agent/context/contextUsage';
import AskContextRing from '../AskContextRing';
import AskQuoteLine from '../AskQuoteLine';
import styles from './index.module.css';

/** 字数达到上限的这个比例时开始变色警示 */
const NEAR_LIMIT_RATIO = 0.9;

export interface AskComposerProps {
  /** 输入内容（受控） */
  value: string;
  onValueChange: (value: string) => void;
  /** 点发送按钮或按 Enter（Shift + Enter 换行）；内容为空 / 超限 / disabled 时不会触发 */
  onSend: () => void;
  /** 点停止按钮（`isGenerating` 为 true 时发送按钮换成它） */
  onStop: () => void;
  isGenerating: boolean;
  placeholder: string;
  /**
   * 发送按钮左侧的上下文用量圆环数据
   *
   * 不传则不渲染圆环 —— 复用方还没有上下文数据时（如控制台的独立闲聊）不必硬造一个。
   */
  contextUsage?: ContextUsage;
  /** 额外禁用发送（如免费额度耗尽）；输入为空或超字数上限时本来就禁用 */
  disabled?: boolean;
  /**
   * 「待发选区」：**下一问将要引用**的那一段（只展示，不参与发送）
   *
   * 传了就在输入框上方渲染一条引用行（同一个 `AskQuoteLine`）。用途是**确认感** ——
   * 弹窗顶部那条通栏引用撤掉之后，用户划完词打开弹窗看不到自己选了哪一段，会怀疑「是不是没选中」。
   * 不传则不渲染（控制台的纯闲聊没有待发选区这个概念）。
   */
  pendingSelection?: { quote: string; heading?: string | null };
  /** 点「待发选区」行尾 `§` chip 时触发（跳回文章对应小节；页内锚定由复用方做） */
  onNavigateHeading?: (heading: string) => void;
}

/**
 * 问答输入区（可复用）：输入框 + 底部工具栏
 *
 * 组件自己负责的（复用方不必重复实现）：
 * - 输入框按内容自动增高，1 行起步、最多 5 行，超出内部滚动（上限只写在 CSS 的 max-height）
 * - Enter 发送 / Shift + Enter 换行
 * - 字数计数与上限校验，上限与后端同源（`budget.ts` 的 `USER_INPUT_LIMITS`）
 * - 发送按钮 ↔ 停止按钮的切换，以及上下文用量小圆环的挂载位置
 *
 * 复用方负责的：
 * - 输入内容与发送逻辑（本组件受控、不发请求）
 * - 占位文案（各场景不同：划词追问 / 控制台闲聊）
 * - 上下文用量数据（可选，来自 `@/agent/context/contextUsage`）
 */
export default function AskComposer({
  value,
  onValueChange,
  onSend,
  onStop,
  isGenerating,
  placeholder,
  contextUsage,
  disabled = false,
  pendingSelection,
  onNavigateHeading,
}: AskComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 输入框随内容自动增高：先归零量出内容真实高度，再撑开；
  // 高度上限只写在 CSS 的 max-height 一处，超出后由 CSS 截断并内部滚动
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [value]);

  // 字数上限与后端校验同源（都来自 budget.ts 的 USER_INPUT_LIMITS），不得各写一份
  const { maxUserPromptChars } = USER_INPUT_LIMITS;
  const usedChars = value.length;
  const isOverLimit = usedChars > maxUserPromptChars;
  const isNearLimit = usedChars > maxUserPromptChars * NEAR_LIMIT_RATIO;
  const counterClassName = [
    styles.charCounter,
    isNearLimit ? styles.charCounterNear : '',
    isOverLimit ? styles.charCounterOver : '',
  ]
    .filter(Boolean)
    .join(' ');

  const canSend = Boolean(value.trim()) && !isOverLimit && !disabled;

  return (
    <div className={styles.inputArea}>
      {/* 待发选区：这一问将要引用哪一段（无选区时整行不渲染，不留空行） */}
      {pendingSelection?.quote && (
        <AskQuoteLine
          quote={pendingSelection.quote}
          heading={pendingSelection.heading}
          onNavigateHeading={onNavigateHeading}
          className={styles.pendingQuote}
        />
      )}

      <textarea
        ref={textareaRef}
        className={styles.textarea}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            if (canSend) onSend();
          }
        }}
        placeholder={placeholder}
        rows={1}
      />

      {/* 底部工具栏：左侧字数计数，右侧「上下文用量圆环 + 发送（生成中为停止）」 */}
      <div className={styles.inputToolbar}>
        {usedChars > 0 && (
          <span className={counterClassName}>
            {usedChars} / {maxUserPromptChars}
          </span>
        )}
        {contextUsage && <AskContextRing usage={contextUsage} />}
        {isGenerating ? (
          <button
            type="button"
            className={styles.stopButton}
            onClick={onStop}
            aria-label="停止生成"
            title="停止生成"
          >
            <Square size={13} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            className={styles.sendButton}
            onClick={onSend}
            disabled={!canSend}
            aria-label="发送"
            title="发送（Enter）"
          >
            <Send size={15} />
          </button>
        )}
      </div>
    </div>
  );
}
