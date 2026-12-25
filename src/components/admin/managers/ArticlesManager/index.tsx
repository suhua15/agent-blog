'use client';
// 后台文章管理：状态筛选（含计数）+ 文章表格（标题/标签/状态/日期/操作）+ 新建/编辑/查看/删除
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils/classNames';
import Modal from '@/components/ui/Modal';
import Pagination from '@/components/ui/Pagination';
import styles from './index.module.css';

interface AdminArticle {
  id: string;
  slug: string;
  title: string;
  published: boolean;
  createdAt: string;
  updatedAt: string;
  views: number;
  tags: { id: string; name: string }[];
}

type Filter = 'all' | 'pub' | 'draft';

const FILTERS: Filter[] = ['all', 'pub', 'draft'];
const FILTER_LABEL: Record<Filter, string> = { all: '全部', pub: '已发布', draft: '草稿' };
/** 每页条数：列表一次取全量，这里只做客户端切片，页码器与切片必须同值 */
const PAGE_SIZE = 20;

export default function ArticlesManager({ onNew, onEdit }: { onNew: () => void; onEdit: (id: string) => void }) {
  const [articles, setArticles] = useState<AdminArticle[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [toast, setToast] = useState('');
  /** 删除二次确认弹窗的目标文章；null = 弹窗关闭 */
  const [deleteTarget, setDeleteTarget] = useState<AdminArticle | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** 勾选中的文章 id（批量删除用） */
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  /** 当前页（1 起）；删到末页空时按 totalPages 夹住后再取切片 */
  const [page, setPage] = useState(1);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/articles');
        if (res.ok && !cancelled) setArticles((await res.json()) as AdminArticle[]);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: articles.length, pub: 0, draft: 0 };
    articles.forEach((p) => c[p.published ? 'pub' : 'draft']++);
    return c;
  }, [articles]);

  const visible = filter === 'all' ? articles : articles.filter((p) => (filter === 'pub' ? p.published : !p.published));
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  /** 末页不满一页：页码器改钉在视口右下，不再跟着表格飘上来 */
  const isShortPage = pageItems.length < PAGE_SIZE;
  /** 当前页全选状态：只按本页展示的行算，被过滤掉的行不参与 */
  const allPageSelected = pageItems.length > 0 && pageItems.every((p) => checked.has(p.id));
  const somePageSelected = pageItems.some((p) => checked.has(p.id));
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = somePageSelected && !allPageSelected;
  }, [somePageSelected, allPageSelected]);

  function toggleCheck(id: string, on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** 全选 / 取消全选仅作用于当前页展示的行；其它页与被过滤掉的行保持各自选中状态 */
  function togglePageCheck(on: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      for (const p of pageItems) {
        if (on) next.add(p.id);
        else next.delete(p.id);
      }
      return next;
    });
  }

  function openDeleteModal(article: AdminArticle) {
    setDeleteTarget(article);
  }

  function closeDeleteModal() {
    if (deleting) return; // 提交中不许关窗，避免状态错乱
    setDeleteTarget(null);
  }

  async function confirmDeleteArticle() {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/articles/${target.id}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      setToast(data.ok ? '✕ 文章已删除' : data.msg || '删除失败');
      if (data.ok) {
        setArticles((prev) => prev.filter((p) => p.id !== target.id));
        setChecked((prev) => {
          const next = new Set(prev);
          next.delete(target.id);
          return next;
        });
      }
      setTimeout(() => setToast(''), 3000);
    } catch {
      setToast('删除失败');
      setTimeout(() => setToast(''), 3000);
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  }

  function openBatchDeleteModal() {
    if (checked.size === 0) {
      setToast('请先勾选文章');
      setTimeout(() => setToast(''), 3000);
      return;
    }
    setBatchDeleteOpen(true);
  }

  function closeBatchDeleteModal() {
    if (batchDeleting) return; // 提交中不许关窗，避免状态错乱
    setBatchDeleteOpen(false);
  }

  async function confirmBatchDelete() {
    if (checked.size === 0 || batchDeleting) return;
    const ids = [...checked];
    setBatchDeleting(true);
    try {
      const res = await fetch('/api/admin/articles', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string; count?: number };
      if (data.ok) {
        const removed = new Set(ids);
        setArticles((prev) => prev.filter((p) => !removed.has(p.id)));
        setChecked(new Set());
        setToast(`✕ 已删除 ${data.count ?? ids.length} 篇文章`);
      } else {
        setToast(data.msg || '删除失败');
      }
    } catch {
      setToast('删除失败');
    } finally {
      setBatchDeleting(false);
      setBatchDeleteOpen(false);
      setTimeout(() => setToast(''), 3000);
    }
  }

  return (
    <div className={cn(styles.container, isShortPage && styles.containerShortPage)}>
      <div className={styles.toolbar}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className={cn(styles.filter, filter === f && styles.filterOn)}
            onClick={() => {
              setFilter(f);
              setPage(1);
            }}
          >
            {FILTER_LABEL[f]} {counts[f]}
          </button>
        ))}
        <button type="button" className={cn(styles.filter, styles.batchDelete)} onClick={openBatchDeleteModal}>
          ✕ 批量删除{checked.size > 0 ? ` (${checked.size})` : ''}
        </button>
        <button type="button" className={cn(styles.filter, styles.primaryButton)} onClick={onNew}>
          + 新建文章
        </button>
      </div>

      <div className={styles.panel}>
        {visible.length === 0 ? (
          <div className={styles.empty}>
            {filter === 'all' ? '还没有文章，点「+ 新建文章」开始写作。' : '该状态下暂无文章。'}
          </div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th className={styles.index}>
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    className={styles.checkbox}
                    aria-label="全选当前页文章"
                    title="全选当前页（只选中本页展示的行）"
                    checked={allPageSelected}
                    onChange={(e) => togglePageCheck(e.target.checked)}
                  />
                  #
                </th>
                <th>标题</th>
                <th>标签</th>
                <th>状态</th>
                <th>浏览次数</th>
                <th>发布日期</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((p, idx) => (
                <tr key={p.id} className={cn(checked.has(p.id) && styles.rowChecked)}>
                  <td className={styles.index}>
                    <input
                      type="checkbox"
                      className={styles.checkbox}
                      aria-label={`选择《${p.title}》`}
                      checked={checked.has(p.id)}
                      onChange={(e) => toggleCheck(p.id, e.target.checked)}
                    />
                    <span>{String((currentPage - 1) * PAGE_SIZE + idx + 1).padStart(2, '0')}</span>
                  </td>
                  <td className={styles.title}>
                    {p.published ? (
                      <Link className={styles.titleLink} href={`/articles/${p.slug}`}>
                        {p.title}
                      </Link>
                    ) : (
                      <span
                        className={styles.draftClickable}
                        onClick={() => onEdit(p.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            onEdit(p.id);
                          }
                        }}
                        title="点击继续编辑草稿"
                      >
                        {p.title}
                      </span>
                    )}
                  </td>
                  <td>
                    <div className={styles.tagList}>
                      {p.tags.map((tag) => (
                        <span key={tag.id} className={styles.tagPill}>
                          {tag.name}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <span className={cn(styles.statusPill, p.published ? styles.statusPub : styles.statusDraft)}>
                      {p.published ? '已发布' : '草稿'}
                    </span>
                  </td>
                  <td className={styles.views}>{p.views}</td>
                  <td className={styles.date}>{p.createdAt}</td>
                  <td className={styles.actions}>
                    <button type="button" className={styles.actionLink} onClick={() => onEdit(p.id)}>
                      编辑
                    </button>
                    {p.published && (
                      <Link className={styles.actionLink} href={`/articles/${p.slug}`}>
                        查看
                      </Link>
                    )}
                    <button
                      type="button"
                      className={cn(styles.actionLink, styles.actionDanger)}
                      onClick={() => openDeleteModal(p)}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {visible.length > 0 && (
        <div className={cn(styles.paginationBar, isShortPage && styles.paginationBarFixed)}>
          <Pagination page={currentPage} pageSize={PAGE_SIZE} total={visible.length} onChange={setPage} />
        </div>
      )}

      {/* ===== 删除文章二次确认弹窗 ===== */}
      <Modal
        open={deleteTarget !== null}
        onClose={closeDeleteModal}
        title="删除文章确认"
        confirmText={deleting ? '删除中' : '确认删除'}
        confirmVariant="danger"
        loading={deleting}
        onConfirm={confirmDeleteArticle}
      >
        {deleteTarget && (
          <>
            <Modal.Description>
              确定要删除文章 <Modal.Highlight>《{deleteTarget.title}》</Modal.Highlight> 吗？
            </Modal.Description>
            <Modal.Hint>提示：删除操作不可撤销，该文章及其下的评论、标签关联将从数据库中彻底抹除。</Modal.Hint>
          </>
        )}
      </Modal>

      {/* ===== 批量删除二次确认弹窗 ===== */}
      <Modal
        open={batchDeleteOpen}
        onClose={closeBatchDeleteModal}
        title="批量删除确认"
        confirmText={batchDeleting ? '删除中' : '确认删除'}
        confirmVariant="danger"
        loading={batchDeleting}
        onConfirm={confirmBatchDelete}
      >
        <Modal.Description>
          确定要删除选中的 <Modal.Highlight>{checked.size}</Modal.Highlight> 篇文章吗？
        </Modal.Description>
        <Modal.Hint>提示：删除操作不可撤销，这些文章及其下的评论、标签关联将从数据库中彻底抹除。</Modal.Hint>
      </Modal>

      {toast && <div className={styles.toast}>{toast}</div>}
    </div>
  );
}
