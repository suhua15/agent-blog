'use client';
// 后台「我的评论」管理模块：展示当前登录博主发表的全部评论，支持按状态筛选、正文行内编辑、删除与文章跳转
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { MessageCircle, Pencil, Trash2, ExternalLink, Check, X, AlertCircle } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import Spinner from '@/components/ui/Spinner';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import styles from './index.module.css';

interface UserComment {
  id: string;
  content: string;
  status: 'pub' | 'pending' | 'denied';
  date: string;
  article: {
    id: string;
    slug: string;
    title: string;
  };
}

// 登录态统一走 <SessionProvider>（见 src/components/layout/SessionProvider.tsx），
// 本模块只负责拉评论列表。
type Filter = 'all' | 'pub' | 'pending' | 'denied';
type CommentStatus = 'pub' | 'pending' | 'denied';

const FILTERS: Filter[] = ['all', 'pub', 'pending', 'denied'];
const FILTER_LABELS: Record<Filter, string> = {
  all: '全部',
  pub: '已发布',
  pending: '待审核',
  denied: '已拒绝',
};

const STATUS_TEXT: Record<CommentStatus, string> = {
  pub: '已发布',
  pending: '待审核',
  denied: '已拒绝',
};

function getAvatarInitial(name: string) {
  return (name || '?').trim().charAt(0).toUpperCase();
}

export default function MyCommentsManager() {
  // 登录态来自服务端注入的上下文：无请求，也没有「还不知道用户是谁」的中间态
  const currentUser = useCurrentUser();
  const [comments, setComments] = useState<UserComment[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [loading, setLoading] = useState(true);

  // 编辑状态管理：editingId -> editingText
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);

  // 删除确认弹窗状态（与用户管理对齐）
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [targetComment, setTargetComment] = useState<UserComment | null>(null);
  const [submittingDelete, setSubmittingDelete] = useState(false);

  // Toast 状态管理
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3000);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const commentsRes = await fetch('/api/user/comments');

        if (!cancelled && commentsRes.ok) {
          const commentsData = (await commentsRes.json()) as UserComment[];
          setComments(commentsData);
        }
      } catch {
        if (!cancelled) showToast('获取评论列表失败，请稍后重试');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [showToast]);

  // 数量统计
  const counts = useMemo(() => {
    const counter: Record<Filter, number> = {
      all: comments.length,
      pub: 0,
      pending: 0,
      denied: 0,
    };
    comments.forEach((comment) => {
      counter[comment.status]++;
    });
    return counter;
  }, [comments]);

  // 筛选后的评论列表
  const visibleComments = useMemo(() => {
    if (filter === 'all') return comments;
    return comments.filter((comment) => comment.status === filter);
  }, [comments, filter]);

  // 开始编辑
  function handleStartEdit(comment: UserComment) {
    setEditingId(comment.id);
    setEditingContent(comment.content);
  }

  // 取消编辑
  function handleCancelEdit() {
    setEditingId(null);
    setEditingContent('');
  }

  // 保存编辑
  async function handleSaveEdit(id: string) {
    if (!editingContent.trim()) {
      showToast('评论内容不能为空');
      return;
    }
    if (editingContent.length > 500) {
      showToast('评论内容不能超过 500 字');
      return;
    }

    try {
      setSavingId(id);
      const res = await fetch(`/api/user/comments/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: editingContent.trim() }),
      });

      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (res.ok && data.ok) {
        setComments((prev) =>
          prev.map((comment) => (comment.id === id ? { ...comment, content: editingContent.trim() } : comment)),
        );
        setEditingId(null);
        setEditingContent('');
        showToast('评论修改已保存');
      } else {
        showToast(data.msg || '保存失败');
      }
    } catch {
      showToast('网络异常，保存失败');
    } finally {
      setSavingId(null);
    }
  }

  // 打开删除确认弹窗
  function openDeleteModal(comment: UserComment) {
    setTargetComment(comment);
    setDeleteModalOpen(true);
  }

  // 关闭删除确认弹窗
  function closeDeleteModal() {
    setDeleteModalOpen(false);
    setTargetComment(null);
  }

  // 确认删除评论
  async function handleConfirmDelete() {
    if (!targetComment) return;

    try {
      setSubmittingDelete(true);
      const res = await fetch(`/api/user/comments/${targetComment.id}`, {
        method: 'DELETE',
      });

      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (res.ok && data.ok) {
        setComments((prev) => prev.filter((comment) => comment.id !== targetComment.id));
        showToast('评论已成功删除');
        closeDeleteModal();
      } else {
        showToast(data.msg || '删除失败');
      }
    } catch {
      showToast('网络异常，删除失败');
    } finally {
      setSubmittingDelete(false);
    }
  }

  return (
    <div className={styles.container}>
      {/* 状态筛选工具条 */}
      <div className={styles.toolbar}>
        {FILTERS.map((item) => (
          <button
            key={item}
            type="button"
            className={filter === item ? `${styles.filterButton} ${styles.filterButtonActive}` : styles.filterButton}
            onClick={() => setFilter(item)}
          >
            <span>{FILTER_LABELS[item]}</span>
            <span>{counts[item]}</span>
          </button>
        ))}

        <div className={styles.toolbarRight}>按时间倒序</div>
      </div>

      {/* 顶部说明提示条 */}
      <div className={styles.infoBanner}>
        <MessageCircle size={15} />
        <span>
          {currentUser?.role === 'admin'
            ? '我是博主，这里是我发出的全部评论与回复记录'
            : '这里是我发出的全部评论与回复记录'}
        </span>
      </div>

      {/* 评论列表面板 */}
      <div className={styles.panel}>
        <div className={styles.panelHead}>
          <span className={styles.panelTitle}>{filter === 'all' ? '全部评论' : `${FILTER_LABELS[filter]}评论`}</span>
          <span className={styles.panelRight}>共 {visibleComments.length} 条记录</span>
        </div>

        {loading ? (
          <div className={styles.emptyState}>正在加载评论数据...</div>
        ) : visibleComments.length === 0 ? (
          <div className={styles.emptyState}>
            {filter === 'all' ? '暂无发表的评论记录' : `暂无${FILTER_LABELS[filter]}的评论`}
          </div>
        ) : (
          <div className={styles.commentList}>
            {visibleComments.map((comment) => {
              const isEditing = editingId === comment.id;
              const isSaving = savingId === comment.id;
              const isAdmin = currentUser?.role === 'admin';
              const authorName = currentUser?.name || (isAdmin ? '博主' : '我');

              return (
                <div key={comment.id} className={styles.commentCard}>
                  {/* 头部信息 */}
                  <div className={styles.cardHeader}>
                    <div className={styles.avatar}>{getAvatarInitial(authorName)}</div>
                    <span className={styles.authorName}>{authorName}</span>
                    {isAdmin && <span className={styles.authorBadge}>博主</span>}
                    <span className={styles.commentTime}>{comment.date}</span>

                    <span
                      className={`${styles.statusPill} ${
                        comment.status === 'pub'
                          ? styles.statusPublished
                          : comment.status === 'pending'
                            ? styles.statusPending
                            : styles.statusDenied
                      }`}
                    >
                      {STATUS_TEXT[comment.status]}
                    </span>
                  </div>

                  {/* 评论正文 / 编辑器 */}
                  {isEditing ? (
                    <div className={styles.editContainer}>
                      <textarea
                        className={styles.editTextarea}
                        value={editingContent}
                        onChange={(e) => setEditingContent(e.target.value)}
                        placeholder="请输入修改后的评论正文..."
                        maxLength={500}
                        rows={3}
                        autoFocus
                      />
                      <div className={styles.editActions}>
                        <button
                          type="button"
                          className={`${styles.actionButton} ${styles.actionButtonPrimary}`}
                          onClick={() => handleSaveEdit(comment.id)}
                          disabled={isSaving}
                        >
                          {isSaving ? <Spinner size={13} /> : <Check size={13} />}
                          <span>{isSaving ? '保存中' : '保存'}</span>
                        </button>
                        <button
                          type="button"
                          className={styles.actionButton}
                          onClick={handleCancelEdit}
                          disabled={isSaving}
                        >
                          <X size={13} />
                          <span>取消</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className={styles.commentContent}>{comment.content}</div>
                  )}

                  {/* 底部归属与操作按钮 */}
                  <div className={styles.cardFooter}>
                    <div className={styles.articleReference}>
                      <span>评论于</span>
                      <Link
                        href={`/articles/${comment.article.slug}#comments`}
                        className={styles.articleLink}
                        target="_blank"
                        rel="noreferrer"
                        title="查看文章详情与评论区"
                      >
                        <span>{comment.article.title}</span>
                        <ExternalLink size={12} />
                      </Link>
                    </div>

                    {!isEditing && (
                      <div className={styles.actionButtonGroup}>
                        <button
                          type="button"
                          className={styles.actionButton}
                          onClick={() => handleStartEdit(comment)}
                          title="修改此条评论"
                        >
                          <Pencil size={12} />
                          <span>编辑</span>
                        </button>
                        <button
                          type="button"
                          className={`${styles.actionButton} ${styles.actionButtonDanger}`}
                          onClick={() => openDeleteModal(comment)}
                          title="删除此条评论"
                        >
                          <Trash2 size={12} />
                          <span>删除</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ===== 删除确认弹窗 ===== */}
      {targetComment && (
        <Modal
          open={deleteModalOpen}
          onClose={closeDeleteModal}
          title="删除评论确认"
          confirmText={submittingDelete ? '删除中' : '确认删除'}
          confirmVariant="danger"
          disabled={submittingDelete}
          loading={submittingDelete}
          onConfirm={handleConfirmDelete}
        >
          <Modal.Description>
            确定要删除在文章 <Modal.Highlight>《{targetComment.article.title}》</Modal.Highlight> 下发表的这条评论吗？
          </Modal.Description>

          <div className={styles.commentQuoteBox}>
            <div className={styles.quoteHeader}>评论内容：</div>
            <div className={styles.quoteContent}>{targetComment.content}</div>
          </div>

          <Modal.Hint>提示：删除操作不可撤销，该评论将从数据库中彻底抹除。</Modal.Hint>
        </Modal>
      )}

      {/* Toast 提示 */}
      {toast && (
        <div className={styles.toast}>
          <AlertCircle size={15} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
