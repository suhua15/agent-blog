'use client';

import type { MouseEvent } from 'react';
import Link from 'next/link';
import { Bot, ExternalLink, GripVertical, Loader2, X } from 'lucide-react';
import AskMessageItemView from '@/components/ask/conversation/ui/AskMessageItemView';
import { groupStepsByAssistantMessage } from '@/components/ask/utils/askStepGrouping';
import { formatDateTimeSeconds } from '@/lib/utils/format';
import { toAuditMessageItem } from '../auditMessage';
import type { SessionDetailData } from '../types';
import styles from '../index.module.css';

interface SessionDrawerProps {
  detail: SessionDetailData | null;
  loading: boolean;
  drawerWidth: number;
  isDragging: boolean;
  onClose: () => void;
  onStartDrag: (event: MouseEvent<HTMLDivElement>) => void;
}

export default function SessionDrawer({
  detail,
  loading,
  drawerWidth,
  isDragging,
  onClose,
  onStartDrag,
}: SessionDrawerProps) {
  const stepsByMessage = groupStepsByAssistantMessage(
    detail?.messages ?? [],
    detail?.steps ?? [],
  );

  return (
    <div className={styles.drawerOverlay} onClick={onClose}>
      <div
        className={styles.drawer}
        style={{ width: `${drawerWidth}px` }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className={`${styles.dragHandle} ${isDragging ? styles.dragHandleActive : ''}`}
          onMouseDown={onStartDrag}
          title="按住向左拖拽拉宽抽屉"
        >
          <GripVertical size={14} className={styles.dragHandleGrip} />
        </div>

        <div className={styles.drawerHeader}>
          <div className={styles.drawerHeaderLeft}>
            <Bot size={17} style={{ color: 'var(--accent)' }} />
            <span className={styles.drawerTitle}>会话只读流水审计</span>
            <span className={styles.drawerResizeHint}>拖拽左边缘调整宽度</span>
          </div>
          <button
            type="button"
            className={styles.drawerCloseBtn}
            onClick={onClose}
            title="关闭抽屉"
          >
            <X size={16} />
          </button>
        </div>

        <div className={styles.drawerBody}>
          {loading ? (
            <div className={styles.loading}>
              <Loader2 size={16} className="animate-spin" /> 加载流水中...
            </div>
          ) : detail ? (
            <>
              <div className={styles.auditMetaBox}>
                <div className={styles.auditMetaRow}>
                  <span>
                    用户：<b>{detail.user.name}</b> ({detail.user.email})
                  </span>
                  <span>
                    模式：
                    <b className={detail.mode === 'own' ? styles.badgeSuccess : styles.badgeMuted}>
                      {detail.mode === 'own'
                        ? '存量会话'
                        : detail.mode === 'mixed'
                          ? '混合模式'
                          : '站长限免'}
                    </b>
                  </span>
                </div>

                {detail.articleTitle && (
                  <div className={styles.auditMetaRow}>
                    <span>
                      关联文章：<b>《{detail.articleTitle}》</b>
                    </span>
                    {detail.articleSlug && (
                      <Link
                        href={`/articles/${detail.articleSlug}`}
                        target="_blank"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 2,
                          color: 'var(--accent)',
                          fontSize: 11,
                        }}
                      >
                        <span>打开文章</span>
                        <ExternalLink size={10} />
                      </Link>
                    )}
                  </div>
                )}

                {detail.heading && (
                  <div className={styles.auditMetaRow}>
                    <span>
                      小节位置：<b>§ {detail.heading}</b>
                    </span>
                  </div>
                )}

                {detail.quote && (
                  <div
                    style={{
                      color: 'var(--text-dim)',
                      fontStyle: 'italic',
                      borderLeft: '2px solid var(--accent)',
                      paddingLeft: 8,
                    }}
                  >
                    &ldquo;{detail.quote}&rdquo;
                  </div>
                )}
              </div>

              <div className={styles.auditMessages}>
                {detail.messages.map((message, index) => (
                  <div key={message.id} className={styles.auditMsgRow}>
                    <div className={styles.auditMsgTop}>
                      <span style={{ fontWeight: 600 }}>#{index + 1}</span>
                      <span>{formatDateTimeSeconds(new Date(message.createdAt))}</span>
                    </div>

                    <AskMessageItemView
                      msg={toAuditMessageItem(message)}
                      steps={stepsByMessage.get(message.id)}
                      metaLabel={
                        message.role === 'user' ? detail.user.name || '匿名用户' : undefined
                      }
                    />

                    {message.role === 'assistant' && (
                      <div className={styles.auditMsgAtom}>
                        <span>
                          耗时: <b>{((message.latencyMs || 0) / 1000).toFixed(1)}s</b>
                        </span>
                        <span>
                          输入（含缓存命中）:{' '}
                          <b>{message.inputTokens?.toLocaleString() || 0} tok</b>
                        </span>
                        <span>
                          出: <b>{message.outputTokens?.toLocaleString() || 0} tok</b>
                        </span>
                        <span>
                          参考成本:{' '}
                          <b>≈ ¥{((message.costCnyMicro || 0) / 1000000).toFixed(4)}</b>
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
