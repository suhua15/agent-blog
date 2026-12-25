'use client';

import { AlertCircle, Plus, Search, Trash2, Loader2, Sparkles } from 'lucide-react';
import Pagination from '@/components/ui/Pagination';
import type { ConsoleSessionItem, QuotaData } from '../types';
import styles from '../../index.module.css';

interface SessionSidebarProps {
  visibleSessions: ConsoleSessionItem[];
  activeSessionId: string;
  isLoadingSessions: boolean;
  pageNum: number;
  total: number;
  searchQuery: string;
  quota: QuotaData;
  quotaPercent: number;
  onBeginNewConversation: () => void;
  onSearchChange: (query: string) => void;
  onSelectSession: (id: string) => void;
  onOpenDelete: (e: React.MouseEvent, session: ConsoleSessionItem) => void;
  onChangePage: (page: number) => void;
}

export default function SessionSidebar({
  visibleSessions,
  activeSessionId,
  isLoadingSessions,
  pageNum,
  total,
  searchQuery,
  quota,
  quotaPercent,
  onBeginNewConversation,
  onSearchChange,
  onSelectSession,
  onOpenDelete,
  onChangePage,
}: SessionSidebarProps) {
  return (
    <aside className={styles.sidebar}>
      <div className={styles.sidebarHeader}>
        <button type="button" className={styles.newSessionButton} onClick={onBeginNewConversation}>
          <Plus size={14} strokeWidth={2.2} />
          <span>新对话</span>
        </button>

        <div className={styles.searchWrapper}>
          <Search size={13} className={styles.searchIcon} />
          <input
            type="text"
            className={styles.searchInput}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索历史提问与文章..."
          />
        </div>
      </div>

      <div className={styles.sessionList}>
        {/* 「新对话」的占位：选中为空时才有 —— 它**不是**一条会话（库里零行），第一句提问后就换成真条目 */}
        {!isLoadingSessions && !activeSessionId && (
          <div className={styles.draftSession}>
            <span className={styles.promptSymbol}>❯</span>
            <span>新对话（未开始）</span>
          </div>
        )}
        {isLoadingSessions && visibleSessions.length === 0 ? (
          <div className={styles.emptySidebar}>
            <Loader2 size={16} className="animate-spin" style={{ display: 'inline', marginRight: 6 }} />
            <span>正在拉取会话列表...</span>
          </div>
        ) : visibleSessions.length === 0 ? (
          <div className={styles.emptySidebar}>{searchQuery ? '未找到相关问答记录' : '暂无问答记录'}</div>
        ) : (
          visibleSessions.map((session) => {
            const isActive = session.id === activeSessionId;
            return (
              <div
                key={session.id}
                className={`${styles.sessionCard} ${isActive ? styles.sessionCardActive : ''} ${
                  session.isUnsent ? styles.sessionCardUnsent : ''
                }`}
                onClick={() => onSelectSession(session.id)}
              >
                <div className={styles.sessionCardTop}>
                  <div className={styles.sessionTitle}>
                    <span className={styles.promptSymbol}>❯</span>
                    {session.title}
                  </div>
                  <button
                    type="button"
                    className={styles.deleteButton}
                    onClick={(e) => onOpenDelete(e, session)}
                    title={session.isUnsent ? '移除这条未发出的提问' : '删除此会话'}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>

                <div className={styles.sessionCardMeta}>
                  {session.isUnsent ? (
                    /* 服务端还没有这一行（第一轮还没被受理）：它是本地那条没落库的提问，不是一条真会话 */
                    <span className={styles.unsentBadge}>
                      <AlertCircle size={12} />
                      未发出（可重试）
                    </span>
                  ) : (
                    <>
                      <span className={styles.sessionArticleTitle} title={session.articleTitle || '独立控制台问答'}>
                        {session.articleTitle ? `《${session.articleTitle}》` : '独立问答'}
                      </span>
                      <span className={styles.sessionTokenBadge}>{session.totalTokens.toLocaleString()} tokens</span>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}

      </div>

      {/* 页码器常驻在列表下方（不跟着列表滚走）；「翻页时列表被别处改动」的提示由它自己弹 */}
      <div className={styles.paginationSlot}>
        <Pagination
          page={pageNum}
          total={total}
          isLoading={isLoadingSessions}
          onChange={onChangePage}
        />
      </div>

      {/* 底部额度余量状态 */}
      <div className={styles.sidebarFooter}>
        <div className={styles.quotaBarRow}>
          <span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Sparkles size={12} /> 剩余额度
            </span>
          </span>
          <span className={styles.quotaValue}>
            <b>{(quota.limitTokens - quota.usedTokens).toLocaleString()}</b> / {quota.limitTokens.toLocaleString()}{' '}
            tokens
          </span>
        </div>

        <div className={styles.quotaTrack}>
          <div className={styles.quotaFill} style={{ width: `${quotaPercent}%` }} />
        </div>

        <div className={styles.quotaFootnote}>免费体验模式 · 多轮对话已实时持久化</div>
      </div>
    </aside>
  );
}
