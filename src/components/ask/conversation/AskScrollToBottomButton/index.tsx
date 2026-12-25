'use client';

import { ArrowDown } from 'lucide-react';
import styles from './index.module.css';

interface AskScrollToBottomButtonProps {
  /** 点击后滚到底部并恢复自动跟随 */
  onScrollToBottom: () => void;
}

/**
 * 「回到底部」悬浮按钮：用户向上翻读、自动跟随脱钩后出现。
 *
 * 必须渲染在**滚动容器内部** —— 位置由 CSS 的 `position: sticky; bottom` 给出，
 * 而 sticky 的定位基准是最近的滚动容器；渲染在容器外就只能靠绝对定位去猜输入区高度。
 * 显隐由调用方决定（跟随中不渲染）。
 */
export default function AskScrollToBottomButton({ onScrollToBottom }: AskScrollToBottomButtonProps) {
  return (
    <button
      type="button"
      className={styles.scrollToBottomButton}
      onClick={onScrollToBottom}
      aria-label="回到底部"
      title="回到底部"
    >
      <ArrowDown size={16} strokeWidth={1.8} />
    </button>
  );
}
