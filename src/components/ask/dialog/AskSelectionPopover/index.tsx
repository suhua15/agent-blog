'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import {
  SECTION_HEADING_LEVELS,
  buildHeadingSelector,
  normalizeHeadingText,
} from '@/agent/context/sectionHeading';
import { LEAD_SECTION_LABEL } from '@/agent/tool/shared/contract';
import { SELECTION_LIMITS } from '@/agent/inputLimits';
import { truncateStepField } from '@/agent/events/steps';
import styles from './index.module.css';

/** 小节边界与 `read_current_article_section` 工具同源（级别的唯一来源是 `SECTION_HEADING_LEVELS`） */
const SECTION_HEADING_SELECTOR = buildHeadingSelector(SECTION_HEADING_LEVELS);

/** 浮钮尺寸：定位按这组数算，改样式要同步改这里 */
const POPOVER_WIDTH = 74;
const POPOVER_HEIGHT = 32;
/** 浮钮与选区之间的间距 */
const POPOVER_GAP = 10;
/** 浮钮与视口边缘的最小留白 */
const VIEWPORT_PADDING = 16;
/** 顶部吸顶栏高度：浮钮落在这条线之上会被遮住，视同放不下 */
const POPOVER_TOP_SAFE = 64;
/** 选区防抖：拖拽划词时 selectionchange 每帧都发一次，等停手再量 */
const SELECTION_DEBOUNCE_MS = 200;

export interface SelectionContext {
  quote: string;
  heading: string;
}

interface AskSelectionPopoverProps {
  articleRef: React.RefObject<HTMLElement | null>;
  onAsk: (context: SelectionContext) => void;
}

interface PopoverPosition {
  top: number;
  left: number;
  isFlipped: boolean;
}

/** 一次量测的产物：浮钮位置 + 它代表的选区 */
interface MeasuredSelection {
  context: SelectionContext;
  position: PopoverPosition;
}

/** 选区祖先节点是否落在排除区（按钮 / 目录 / 评论 / 代码块工具条 / 阅读设置球） */
function isExcludedNode(articleEl: HTMLElement, node: Node): boolean {
  let current: HTMLElement | null = node instanceof HTMLElement ? node : node.parentElement;
  while (current && current !== articleEl) {
    const className = typeof current.className === 'string' ? current.className : '';
    if (
      current.tagName === 'BUTTON' ||
      current.tagName === 'ASIDE' ||
      current.tagName === 'NAV' ||
      className.includes('codebar') ||
      className.includes('copyButton') ||
      className.includes('settingsFab') ||
      current.id === 'discuss'
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

/** 选区起点所属小节 = 起点之前（含起点本身是标题）的最后一个 h1/h2/h3；一个都没有 → 「文首」 */
function resolveHeading(articleEl: HTMLElement, startContainer: Node): string {
  const startElement =
    startContainer instanceof HTMLElement ? startContainer : startContainer.parentElement;
  if (!startElement) return LEAD_SECTION_LABEL;

  let heading = LEAD_SECTION_LABEL;
  const headingElements = Array.from(
    articleEl.querySelectorAll<HTMLElement>(SECTION_HEADING_SELECTOR),
  );
  for (const headingElement of headingElements) {
    // 标题排在选区起点之后 → 后面的更晚，停
    if (startElement.compareDocumentPosition(headingElement) & Node.DOCUMENT_POSITION_FOLLOWING) {
      break;
    }
    heading = normalizeHeadingText(headingElement.textContent ?? '');
  }
  return heading;
}

/**
 * 按选区矩形的**视口内可见部分**定位浮钮：上方放不下翻到下方，两侧再放不下就夹在视口内。
 * 跨小节的长选区会超出视口，直接用 rect.bottom 当锚点会把浮钮送到屏幕外。
 */
function computePosition(rect: DOMRect): PopoverPosition {
  const visibleTop = Math.max(rect.top, 0);
  const visibleBottom = Math.min(rect.bottom, window.innerHeight);

  let isFlipped = false;
  let top = visibleTop - POPOVER_HEIGHT - POPOVER_GAP;
  if (top < POPOVER_TOP_SAFE) {
    top = visibleBottom + POPOVER_GAP;
    isFlipped = true;
  }
  // 选区比视口还高时上下都放不下：贴视口底部，浮钮必须可见
  if (top + POPOVER_HEIGHT > window.innerHeight - VIEWPORT_PADDING) {
    top = Math.max(POPOVER_TOP_SAFE, window.innerHeight - POPOVER_HEIGHT - VIEWPORT_PADDING);
    isFlipped = true;
  }

  let left = rect.left + rect.width / 2 - POPOVER_WIDTH / 2;
  if (left < VIEWPORT_PADDING) {
    left = VIEWPORT_PADDING;
  } else if (left + POPOVER_WIDTH > window.innerWidth - VIEWPORT_PADDING) {
    left = window.innerWidth - POPOVER_WIDTH - VIEWPORT_PADDING;
  }

  return { top, left, isFlipped };
}

/**
 * 划词浮钮：监听 selectionchange（200ms 防抖）与滚动/缩放（逐帧重算），
 * 把选区收敛成「引用原文（按 `SELECTION_LIMITS` 截断）+ 所属小节」并浮在选区上方。
 * 跨小节的长选区同样出钮 —— 截断交给与请求体同源的 `truncateStepField`，不在这里拒收。
 */
export default function AskSelectionPopover({ articleRef, onAsk }: AskSelectionPopoverProps) {
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const [currentContext, setCurrentContext] = useState<SelectionContext | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frameRef = useRef<number | null>(null);

  const clearSelectionState = useCallback(() => {
    setPosition(null);
    setCurrentContext(null);
  }, []);

  const measureSelection = useCallback((): MeasuredSelection | null => {
    const articleEl = articleRef.current;
    const selection = window.getSelection();
    if (!articleEl || !selection || selection.isCollapsed || selection.rangeCount === 0) {
      return null;
    }

    const text = selection.toString().trim();
    if (!text) return null;

    const range = selection.getRangeAt(0);
    if (!articleEl.contains(range.startContainer) || !articleEl.contains(range.endContainer)) {
      return null;
    }
    if (isExcludedNode(articleEl, range.startContainer) || isExcludedNode(articleEl, range.endContainer)) {
      return null;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    // 整段选区滚出视口 → 收起，不跟随
    if (rect.bottom < 0 || rect.top > window.innerHeight) return null;

    return {
      context: {
        quote: truncateStepField(text, SELECTION_LIMITS.quoteMaxChars).text,
        heading: resolveHeading(articleEl, range.startContainer),
      },
      position: computePosition(rect),
    };
  }, [articleRef]);

  const applySelection = useCallback(() => {
    const measured = measureSelection();
    if (!measured) {
      clearSelectionState();
      return;
    }
    setCurrentContext(measured.context);
    setPosition(measured.position);
  }, [clearSelectionState, measureSelection]);

  const handleSelectionChange = useCallback(() => {
    clearTimeout(debounceRef.current ?? undefined);
    debounceRef.current = setTimeout(applySelection, SELECTION_DEBOUNCE_MS);
  }, [applySelection]);

  // 滚动/缩放不能让浮钮消失：浮钮是 fixed，位置必须跟着选区重算（逐帧合并，避免一次滚动算几十遍）
  const handleViewportChange = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      applySelection();
    });
  }, [applySelection]);

  useEffect(() => {
    document.addEventListener('selectionchange', handleSelectionChange);
    window.addEventListener('scroll', handleViewportChange, { passive: true });
    window.addEventListener('resize', handleViewportChange, { passive: true });

    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      window.removeEventListener('scroll', handleViewportChange);
      window.removeEventListener('resize', handleViewportChange);
      clearTimeout(debounceRef.current ?? undefined);
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    };
  }, [handleSelectionChange, handleViewportChange]);

  if (!position || !currentContext) {
    return null;
  }

  return (
    <div
      className={styles.popoverWrapper}
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
      }}
    >
      <button
        type="button"
        className={styles.popover}
        onMouseDown={(e) => {
          // 防止点击时由于失焦触发 selectionchange 导致被销毁
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={() => {
          if (currentContext) {
            onAsk(currentContext);
            // 选区随点击被消费：收掉页内高亮，滚动时也就不会再冒出同一段的浮钮
            window.getSelection()?.removeAllRanges();
            clearSelectionState();
          }
        }}
      >
        <span className={styles.label}>问一问</span>
      </button>
      {position.isFlipped ? <div className={styles.arrowTop} /> : <div className={styles.arrowBottom} />}
    </div>
  );
}
