'use client';

import { useState } from 'react';
import styles from './index.module.css';

export interface AskQuoteLineProps {
  /** 选区原文（≤ 500 码点） */
  quote: string;
  /** 服务端定位到的小节名；没有就不渲染行尾 chip */
  heading?: string | null;
  /** 点行尾 `§` chip：跳回文章对应小节（页内锚定 + 渐隐高亮由外层做） */
  onNavigateHeading?: (heading: string) => void;
  /**
   * 外部间距覆盖
   *
   * 同一个组件落在两处（提问气泡内 / 输入区上方的「待发选区」），两处的分隔线方向与留白都不同，
   * 因此**分隔线不进本组件**：谁摆放谁负责（气泡那处是上边线、输入区那处是下边线）。
   */
  className?: string;
}

/**
 * 选区引用行 —— **唯一实现**，两处复用：
 * 1. 提问气泡**内部、正文之下**（`AskMessageItemView`）：这一轮问的是哪一段；
 * 2. 输入框**上方**（`AskComposer` 的 `pendingSelection`）：这一问**将要**引用哪一段 ——
 *    弹窗顶部那条通栏引用撤掉之后，用户划完词打开弹窗看不到自己选了哪段，会怀疑「是不是没选中」。
 *
 * 【交互】
 * - 默认**单行省略**；点整行 → 展开完整引用（保留原换行），再点收起；
 * - 行尾 `§ 小节名` 是**同级独立按钮**（与整行展开不嵌套）：点它跳回文章对应小节。
 *   两个动作各自独立，所以不需要 stopPropagation 这类互相防误触的补丁。
 */
export default function AskQuoteLine({
  quote,
  heading,
  onNavigateHeading,
  className,
}: AskQuoteLineProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <div
      className={`${styles.quoteLine} ${isExpanded ? styles.quoteLineExpanded : ''} ${className || ''}`.trim()}
    >
      <button
        type="button"
        className={styles.quoteLineToggle}
        onClick={() => setIsExpanded((previous) => !previous)}
        title={isExpanded ? '收起引用' : '展开完整引用'}
      >
        <span className={styles.quoteLineMark}>▌</span>
        <span className={styles.quoteLineText}>{quote}</span>
      </button>
      {heading && (
        <button
          type="button"
          className={styles.headingChip}
          onClick={() => onNavigateHeading?.(heading)}
          title={`跳到「${heading}」`}
        >
          § {heading}
        </button>
      )}
    </div>
  );
}
