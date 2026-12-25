'use client';
// 后台评论管理：状态筛选（含计数）+ 评论行（通过/恢复/删除/回复占位）+ 批量操作
// 数据源 /api/admin/comments（proxy + 内部 admin 双重校验）
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils/classNames'
import { escapeHtml } from '@/lib/utils/escapeHtml';
import Modal from '@/components/ui/Modal';
import styles from './index.module.css';

interface AdminComment {
  id: string;
  userName: string;
  userEmail: string;
  content: string;
  status: 'pub' | 'pending' | 'denied';
  date: string;
  article: { slug: string; title: string };
}

type Filter = 'all' | 'pub' | 'pending' | 'denied';
type CommentStatus = 'pub' | 'pending' | 'denied';

const FILTERS: Filter[] = ['all', 'pending', 'pub', 'denied'];
const FILTER_LABEL: Record<Filter, string> = {
  all: '全部',
  pending: '待审核',
  pub: '已通过',
  denied: '已拒绝',
};
const STATUS_TEXT: Record<CommentStatus, string> = {
  pub: '已通过',
  pending: '待审核',
  denied: '已拒绝',
};

function avatar(name: string) {
  return (name || '?').trim().charAt(0).toUpperCase();
}

export default function CommentsManager() {
  const [comments, setComments] = useState<AdminComment[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 删除确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<AdminComment | null>(null);
  // 批量删除确认弹窗状态
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3000);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/comments');
        if (res.ok && !cancelled) setComments((await res.json()) as AdminComment[]);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: comments.length, pub: 0, pending: 0, denied: 0 };
    comments.forEach((cm) => {
      c[cm.status]++;
    });
    return c;
  }, [comments]);

  const visible = filter === 'all' ? comments : comments.filter((c) => c.status === filter);

  function toggleCheck(id: string, on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function setStatus(id: string, status: CommentStatus) {
    const res = await fetch(`/api/admin/comments/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
    if (data.ok) {
      setComments((prev) => prev.map((c) => (c.id === id ? { ...c, status } : c)));
      setChecked((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      showToast(`✔ 评论${STATUS_TEXT[status]}`);
    } else {
      showToast(data.msg || '操作失败');
    }
  }

  async function removeComment(id: string) {
    const res = await fetch(`/api/admin/comments/${id}`, { method: 'DELETE' });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
    if (data.ok) {
      setComments((prev) => prev.filter((c) => c.id !== id));
      setChecked((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setRemoving((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      showToast('✕ 评论已删除');
    } else {
      showToast(data.msg || '操作失败');
    }
  }

  /** 先播 260ms 移除动画，再调 DELETE */
  function removeWithAnimation(id: string) {
    setRemoving((prev) => new Set(prev).add(id));
    setTimeout(() => removeComment(id), 260);
  }

  function openDeleteModal(comment: AdminComment) {
    setDeleteTarget(comment);
  }

  function closeDeleteModal() {
    setDeleteTarget(null);
  }

  /** 确认删除：关闭弹窗后沿用原有淡出动画 + DELETE 流程 */
  function handleConfirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    closeDeleteModal();
    removeWithAnimation(target.id);
  }

  function openBatchDeleteModal() {
    if (!checked.size) {
      showToast('请先勾选评论');
      return;
    }
    setBatchDeleteOpen(true);
  }

  /** 确认批量删除：关闭弹窗后沿用原有批量 DELETE 流程 */
  function handleConfirmBatchDelete() {
    setBatchDeleteOpen(false);
    batchRemove();
  }

  async function batchSetStatus(status: CommentStatus) {
    if (!checked.size) {
      showToast('请先勾选评论');
      return;
    }
    await Promise.all([...checked].map((id) => setStatus(id, status)));
    showToast(`✔ 批量${STATUS_TEXT[status]}完成`);
  }

  async function batchRemove() {
    if (!checked.size) {
      showToast('请先勾选评论');
      return;
    }
    await Promise.all([...checked].map((id) => removeComment(id)));
    showToast('✕ 已批量删除评论');
  }

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className={cn(styles.filter, filter === f && styles.filterOn)}
            onClick={() => setFilter(f)}
          >
            {FILTER_LABEL[f]} {counts[f]}
          </button>
        ))}
        <div className={styles.batchButtons}>
          <button
            type="button"
            className={cn(styles.batchButton, styles.batchGhost)}
            onClick={() => batchSetStatus('pub')}
          >
            批量通过
          </button>
          <button type="button" className={cn(styles.batchButton, styles.batchDanger)} onClick={openBatchDeleteModal}>
            批量删除
          </button>
        </div>
      </div>

      <div className={styles.panel}>
        <div className={styles.panelHead}>
          <span className={styles.panelTitle}>全部评论</span>
          <span className={styles.panelRight}>按时间倒序 · 数据实时读写</span>
        </div>

        {visible.length === 0 ? (
          <div className={styles.empty}>暂无评论</div>
        ) : (
          <div className={styles.list}>
            {visible.map((c) => (
              <div key={c.id} className={cn(styles.row, removing.has(c.id) && styles.rowRemoving)}>
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  checked={checked.has(c.id)}
                  onChange={(e) => toggleCheck(c.id, e.target.checked)}
                />
                <div className={styles.avatar}>{avatar(c.userName)}</div>
                <div className={styles.mid}>
                  <div className={styles.who}>
                    <b>{escapeHtml(c.userName)}</b>
                    <span>{escapeHtml(c.userEmail)}</span>
                    <span>·</span>
                    <span>{c.date}</span>
                    <span
                      className={cn(
                        styles.statusPill,
                        c.status === 'pub' && styles.statusPub,
                        c.status === 'pending' && styles.statusPending,
                        c.status === 'denied' && styles.statusDenied,
                      )}
                    >
                      {STATUS_TEXT[c.status]}
                    </span>
                  </div>
                  <div className={styles.text}>{escapeHtml(c.content)}</div>
                  <div className={styles.articleRef}>
                    评论于 <Link href={`/articles/${c.article.slug}`}>{c.article.title}</Link>
                  </div>
                </div>
                <div className={styles.ops}>
                  {c.status !== 'pub' && (
                    <button
                      type="button"
                      className={cn(styles.opButton, styles.opOk)}
                      onClick={() => setStatus(c.id, 'pub')}
                    >
                      {c.status === 'denied' ? '恢复' : '通过'}
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.opButton}
                    onClick={() => showToast('回复功能开发中（UI 示意）')}
                  >
                    回复
                  </button>
                  <button
                    type="button"
                    className={cn(styles.opButton, styles.opDel)}
                    onClick={() => openDeleteModal(c)}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ===== 删除评论确认弹窗 ===== */}
      {deleteTarget && (
        <Modal
          open={deleteTarget !== null}
          onClose={closeDeleteModal}
          title="删除评论确认"
          confirmText="确认删除"
          confirmVariant="danger"
          onConfirm={handleConfirmDelete}
        >
          <Modal.Description>
            确定要删除用户 <Modal.Highlight>{escapeHtml(deleteTarget.userName)}</Modal.Highlight> 在文章{' '}
            <Modal.Highlight>《{deleteTarget.article.title}》</Modal.Highlight> 下发表的这条评论吗？
          </Modal.Description>

          <div className={styles.commentQuoteBox}>
            <div className={styles.quoteHeader}>评论内容：</div>
            <div className={styles.quoteContent}>{escapeHtml(deleteTarget.content)}</div>
          </div>

          <Modal.Hint>提示：删除操作不可撤销，该评论将从数据库中彻底抹除。</Modal.Hint>
        </Modal>
      )}

      {/* ===== 批量删除评论确认弹窗 ===== */}
      <Modal
        open={batchDeleteOpen}
        onClose={() => setBatchDeleteOpen(false)}
        title="批量删除评论确认"
        confirmText="确认删除"
        confirmVariant="danger"
        onConfirm={handleConfirmBatchDelete}
      >
        <Modal.Description>
          确定要删除选中的 <Modal.Highlight>{checked.size}</Modal.Highlight> 条评论吗？
        </Modal.Description>
        <Modal.Hint>提示：删除操作不可撤销，这些评论将从数据库中彻底抹除。</Modal.Hint>
      </Modal>

      {toast && <div className={styles.toast}>{toast}</div>}
    </div>
  );
}
