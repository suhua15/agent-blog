'use client';

import Link from 'next/link';
import styles from '../index.module.css';
import type { QuotaState } from '../types';

interface AskQuotaBarProps {
  quota: QuotaState;
  /** 游客没有「我的问答」控制台，入口不显示 */
  isGuest: boolean;
  showCostDetail: boolean;
  /** 助手消息带 atom 的轮次数 */
  assistantAtomCount: number;
  onToggleCostDetail: () => void;
}

export default function AskQuotaBar({
  quota,
  isGuest,
  showCostDetail,
  assistantAtomCount,
  onToggleCostDetail,
}: AskQuotaBarProps) {
  const usedPercentage = Math.min(100, Math.round((quota.usedTokens / Math.max(1, quota.limitTokens)) * 100));

  return (
    <div className={styles.quotaBar}>
      <div className={styles.quotaLeft}>
        <button
          type="button"
          className={`${styles.costDetailToggle} ${showCostDetail ? styles.costDetailToggleActive : ''}`}
          onClick={onToggleCostDetail}
        >
          费用明细 {assistantAtomCount > 0 && `(${assistantAtomCount})`} {showCostDetail ? '▴' : '▾'}
        </button>
      </div>

      <div className={styles.quotaCenter}>
        <span>免费额度（实收，缓存命中不计）:</span>
        <div className={styles.quotaTrack}>
          <div
            className={styles.quotaFill}
            style={{
              width: `${usedPercentage}%`,
              ...(quota.isExhausted ? { background: 'var(--danger)' } : {}),
            }}
          />
        </div>
        <span>
          已用 <b>{quota.usedTokens.toLocaleString()}</b> / {quota.limitTokens.toLocaleString()} token
          {quota.isExhausted && (
            <span style={{ color: 'var(--danger)', marginLeft: '4px' }}>(已用尽)</span>
          )}
        </span>
      </div>

      <div className={styles.quotaRight}>
        {!isGuest && (
          <Link href="/admin?menu=myask" className={styles.toConsoleLink}>
            打开我的问答 ↗
          </Link>
        )}
      </div>
    </div>
  );
}
