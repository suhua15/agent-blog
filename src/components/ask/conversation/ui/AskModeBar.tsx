'use client';

import styles from '../index.module.css';

interface AskModeBarProps {
  /** 剩余免费 token */
  remainingTokens: number;
}

export default function AskModeBar({ remainingTokens }: AskModeBarProps) {
  return (
    <div className={styles.modeBar}>
      <div className={styles.modeBadge}>
        <span className={styles.modeTagFree}>限免体验模式</span>
        <span>余量: {remainingTokens.toLocaleString()} token</span>
      </div>
    </div>
  );
}
