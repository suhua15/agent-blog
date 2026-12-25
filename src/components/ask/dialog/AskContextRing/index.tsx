'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { ContextUsage } from '@/agent/context/contextUsage';
import styles from './index.module.css';

/** 面板底部那句「数字从哪来」的说明：分母是**我们自己的会话预算**（`contextTokensPerSession`），与模型窗口无关 */
const USAGE_NOTE = '≈ 估算值（本项目成本模型）；分母是会话预算（整个会话的上下文上限，多轮共用），不是模型窗口';

/**
 * 圆环几何：尺寸与描边写在这里，半径与周长由它们派生 —— 不三处各写一个数
 * （`viewBox` 与 `width/height` 共用同一个尺寸，缩放时不需要另调）。
 */
const RING_SIZE_PIXELS = 20;
const RING_STROKE_PIXELS = 2.5;
const RING_RADIUS = (RING_SIZE_PIXELS - RING_STROKE_PIXELS) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_CENTER = RING_SIZE_PIXELS / 2;

/** token 数展示：小于 1000 给原数，千 / 百万各留一位小数（与费用明细同一套读法） */
function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}K`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/** 占比文案：一点没用写 0%，用了一点但不足 0.1% 写 <0.1%（不四舍五入成看起来没用的 0%） */
function formatPercent(ratio: number): string {
  const percent = ratio * 100;
  if (percent === 0) return '0%';
  if (percent < 0.1) return '<0.1%';
  if (percent < 10) return `${percent.toFixed(1)}%`;
  return `${Math.round(percent)}%`;
}

interface AskContextRingProps {
  usage: ContextUsage;
}

/**
 * 上下文用量小圆环（发送按钮左侧）
 *
 * - 静止态：灰色底环，已用部分用鎏金弧线表示（分母恒为**会话预算**，所以总有占比）
 * - 悬浮：上方一行提示「上下文已用 X%」
 * - 点击：上方展开详情（已用 / 会话预算 + 系统提示词 / 工具定义 / 对话消息三桶）
 *
 * ⚠️ 数字全部来自 `estimateContextUsage` 的**估算**，界面一律带「≈」，不冒充当上游权威用量。
 */
export default function AskContextRing({ usage }: AskContextRingProps) {
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  /** 面板与按钮的关联 id：`useId` 保证同页多个实例（工作台多会话）不会撞车 */
  const panelId = useId();

  // 点面板以外的地方收起面板（悬浮提示由 CSS :hover 管，不需要 JS）
  useEffect(() => {
    if (!isPanelOpen) return;

    const handleMouseDown = (event: MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setIsPanelOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [isPanelOpen]);

  const { totalTokens, sessionBudgetTokens, usedRatio } = usage;

  const percentText = formatPercent(usedRatio);
  const totalText = `≈${formatTokenCount(totalTokens)}`;
  const hoverText = `上下文已用 ${percentText}`;

  const buckets = [
    { label: '系统提示词', tokens: usage.systemPromptTokens },
    { label: '工具声明', tokens: usage.toolTokens },
    { label: '对话消息', tokens: usage.messageTokens },
  ];

  return (
    <div className={styles.wrapper} ref={wrapperRef}>
      <button
        type="button"
        className={styles.ringButton}
        onClick={() => setIsPanelOpen((previous) => !previous)}
        aria-label="上下文使用情况"
        aria-expanded={isPanelOpen}
        aria-controls={panelId}
      >
        <svg
          className={styles.ring}
          width={RING_SIZE_PIXELS}
          height={RING_SIZE_PIXELS}
          viewBox={`0 0 ${RING_SIZE_PIXELS} ${RING_SIZE_PIXELS}`}
          aria-hidden="true"
        >
          <circle
            className={styles.ringTrack}
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            fill="none"
            strokeWidth={RING_STROKE_PIXELS}
          />
          {/* 已用弧线：一点没用时整环保持灰色 */}
          {usedRatio > 0 && (
            <circle
              className={styles.ringProgress}
              cx={RING_CENTER}
              cy={RING_CENTER}
              r={RING_RADIUS}
              fill="none"
              strokeWidth={RING_STROKE_PIXELS}
              strokeLinecap="round"
              strokeDasharray={`${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
              strokeDashoffset={RING_CIRCUMFERENCE * (1 - usedRatio)}
              transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
            />
          )}
        </svg>
      </button>

      {/* 悬浮提示：展开详情时不再显示，避免两块浮层叠在一起 */}
      {!isPanelOpen && <div className={styles.hoverTip}>{hoverText}</div>}

      {isPanelOpen && (
        <div className={styles.panel} id={panelId} role="region" aria-label="上下文使用详情">
          <div className={styles.panelHeader}>
            <span className={styles.panelTitle}>
              {percentText ? `上下文已用 ${percentText}` : '上下文用量'}
            </span>
            <span className={styles.panelTotal}>
              {totalText}
              {` / ${formatTokenCount(sessionBudgetTokens)}`}
            </span>
          </div>

          <div className={styles.barTrack}>
            <div
              className={styles.barFill}
              style={{ width: `${usedRatio * 100}%` }}
            />
          </div>

          <ul className={styles.rows}>
            {buckets.map((bucket) => (
              <li key={bucket.label} className={styles.row}>
                <span className={styles.rowLabel}>{bucket.label}</span>
                <span className={styles.rowTokens}>≈{formatTokenCount(bucket.tokens)}</span>
                <span className={styles.rowPercent}>
                  {formatPercent(bucket.tokens / sessionBudgetTokens)}
                </span>
              </li>
            ))}
          </ul>

          <p className={styles.panelNote}>{USAGE_NOTE}</p>
        </div>
      )}
    </div>
  );
}
