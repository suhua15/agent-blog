'use client';

import { Bot, Eye, Loader2, Search } from 'lucide-react';
import type { AuditSessionItem } from '../types';
import styles from '../index.module.css';

interface SessionsViewProps {
  sessions: AuditSessionItem[];
  loading: boolean;
  searchQuery: string;
  page: number;
  totalPages: number;
  selectedSessionId: string | null;
  onSearchChange: (value: string) => void;
  onSearch: () => void;
  onPageChange: (page: number) => void;
  onOpenAudit: (sessionId: string) => void;
}

export default function SessionsView({
  sessions,
  loading,
  searchQuery,
  page,
  totalPages,
  selectedSessionId,
  onSearchChange,
  onSearch,
  onPageChange,
  onOpenAudit,
}: SessionsViewProps) {
  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <span className={styles.panelTitle}>
          <Bot size={16} /> 全站问答会话只读审计
        </span>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            type="text"
            className={styles.formInput}
            style={{ width: 260, padding: '6px 12px' }}
            placeholder="搜索用户、文章或提问..."
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onSearch();
            }}
          />
          <button type="button" className={styles.primaryButton} onClick={onSearch}>
            <Search size={14} />
            <span>搜索</span>
          </button>
        </div>
      </div>

      <div className={styles.tableWrapper}>
        <table className={styles.dataTable}>
          <thead>
            <tr>
              <th>提问用户</th>
              <th>会话主题 / 引用</th>
              <th>关联文章</th>
              <th>模式</th>
              <th>轮次</th>
              <th>消耗 Tokens</th>
              <th>折算费用</th>
              <th>时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={9} className={styles.loading}>
                  <Loader2 size={16} className="animate-spin" /> 加载审计记录中...
                </td>
              </tr>
            ) : sessions.length === 0 ? (
              <tr>
                <td colSpan={9} className={styles.loading}>暂无问答审计记录</td>
              </tr>
            ) : (
              sessions.map((session) => {
                const isSelected = selectedSessionId === session.id;
                return (
                  <tr
                    key={session.id}
                    className={`${styles.rowClickable} ${isSelected ? styles.rowActive : ''}`}
                    onClick={() => onOpenAudit(session.id)}
                  >
                    <td>
                      <span style={{ fontWeight: 600 }}>{session.user.name || '匿名用户'}</span>
                      <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {session.user.email}
                      </div>
                    </td>
                    <td
                      style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}
                      title={session.title}
                    >
                      {session.heading ? `§ ${session.heading}` : session.title}
                    </td>
                    <td style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {session.articleTitle ? `《${session.articleTitle}》` : '独立控制台'}
                    </td>
                    <td>
                      <span
                        className={
                          session.mode === 'own'
                            ? styles.badgeSuccess
                            : session.mode === 'mixed'
                              ? styles.badgeAccent
                              : styles.badgeMuted
                        }
                      >
                        {session.mode === 'own'
                          ? '存量会话'
                          : session.mode === 'mixed'
                            ? '混合模式'
                            : '站长限免'}
                      </span>
                    </td>
                    <td>{session.messageCount} 轮</td>
                    <td title="含缓存命中的总量；免费额度按实收扣，两者不等（实收看用户行的额度实收列）">
                      {session.totalTokens.toLocaleString()} tokens
                    </td>
                    <td>≈ ¥{(session.totalCostMicro / 1000000).toFixed(4)}</td>
                    <td>
                      {new Date(session.updatedAt).toLocaleDateString([], {
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td>
                      <button
                        type="button"
                        className={styles.iconActionBtn}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenAudit(session.id);
                        }}
                        title="在右侧抽屉展开审计流水"
                      >
                        <Eye size={13} />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
          <button
            type="button"
            className={styles.iconActionBtn}
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            上一页
          </button>
          <span style={{ fontSize: 12, color: 'var(--muted)', alignSelf: 'center' }}>
            第 {page} / {totalPages} 页
          </span>
          <button
            type="button"
            className={styles.iconActionBtn}
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
}
