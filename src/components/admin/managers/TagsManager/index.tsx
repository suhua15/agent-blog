'use client';
// 后台标签管理：标签云（字号=文章数）+ 表格（文章数/最近使用/创建时间）+ 编辑弹窗（新建/重命名）+ 删除确认弹窗
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils/classNames';
import Modal from '@/components/ui/Modal';
import styles from './index.module.css';

interface AdminTag {
  id: string;
  name: string;
  count: number;
  recent: string | null;
  createdAt: string;
}

export default function TagsManager() {
  const [tags, setTags] = useState<AdminTag[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTag, setEditingTag] = useState<AdminTag | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 删除确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<AdminTag | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/tags');
        if (res.ok && !cancelled) setTags((await res.json()) as AdminTag[]);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (modalOpen) setTimeout(() => inputRef.current?.focus(), 60);
  }, [modalOpen]);

  const maxCount = useMemo(() => Math.max(0, ...tags.map((t) => t.count)), [tags]);

  function openCreate() {
    setEditingTag(null);
    setName('');
    setError('');
    setModalOpen(true);
  }
  function openEdit(tag: AdminTag) {
    setEditingTag(tag);
    setName(tag.name);
    setError('');
    setModalOpen(true);
  }
  function closeModal() {
    setModalOpen(false);
    setError('');
  }

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  }

  async function saveTag() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('标签名不能为空');
      return;
    }
    if (tags.some((t) => t.name === trimmed && t.id !== editingTag?.id)) {
      setError(`标签 #${trimmed} 已存在`);
      return;
    }
    try {
      const res = editingTag
        ? await fetch(`/api/admin/tags/${editingTag.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: trimmed }),
          })
        : await fetch('/api/admin/tags', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: trimmed }),
          });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (data.ok) {
        setModalOpen(false);
        showToast(editingTag ? `✔ 标签已保存为 #${trimmed}` : `✔ 标签 #${trimmed} 已创建`);
        refresh();
      } else {
        setError(data.msg || '保存失败');
      }
    } catch {
      setError('网络异常，请稍后再试');
    }
  }

  function openDeleteModal(tag: AdminTag) {
    setDeleteTarget(tag);
  }

  function closeDeleteModal() {
    setDeleteTarget(null);
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      const res = await fetch(`/api/admin/tags/${deleteTarget.id}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (data.ok) {
        showToast(`✕ 标签 #${deleteTarget.name} 已删除`);
        closeDeleteModal();
        refresh();
      } else {
        showToast(data.msg || '删除失败');
      }
    } catch {
      showToast('网络异常，请稍后再试');
    } finally {
      setDeleting(false);
    }
  }

  async function refresh() {
    try {
      const res = await fetch('/api/admin/tags');
      if (res.ok) setTags((await res.json()) as AdminTag[]);
    } catch {
      /* ignore */
    }
  }

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        <span className={cn(styles.filter, styles.filterOn)}>全部 {tags.length}</span>
        <button type="button" className={cn(styles.filter, styles.primaryButton)} onClick={openCreate}>
          + 新建标签
        </button>
      </div>

      <div className={cn(styles.panel, styles.cloudPanel)}>
        <div className={styles.panelHead}>
          <span className={styles.panelTitle}>标签云</span>
          <span className={styles.panelRight}>字号代表文章数 · 点击标签可编辑</span>
        </div>
        <div className={styles.cloud}>
          {tags.length === 0 ? (
            <span className={styles.cloudEmpty}>暂无标签</span>
          ) : (
            tags.map((t) => (
              <button
                key={t.id}
                type="button"
                className={cn(
                  styles.cloudTag,
                  t.count === maxCount && maxCount > 0 && styles.cloudBig,
                  t.count <= 1 && styles.cloudSmall,
                )}
                title={`编辑 #${t.name}`}
                onClick={() => openEdit(t)}
              >
                {t.name} <span className={styles.cloudCount}>{t.count}</span>
              </button>
            ))
          )}
        </div>
      </div>

      <div className={styles.panel}>
        <div className={styles.panelHead}>
          <span className={styles.panelTitle}>标签列表</span>
          <span className={styles.panelRight}>{tags.length} 个标签</span>
        </div>
        {tags.length === 0 ? (
          <div className={styles.empty}>暂无标签</div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>标签</th>
                <th>文章数</th>
                <th>最近使用</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {tags.map((t) => (
                <tr key={t.id}>
                  <td className={styles.tagName}>{t.name}</td>
                  <td>{t.count}</td>
                  <td className={styles.date}>{t.recent || '—'}</td>
                  <td className={styles.date}>{t.createdAt}</td>
                  <td className={styles.actions}>
                    <button type="button" className={styles.actionLink} onClick={() => openEdit(t)}>
                      编辑
                    </button>
                    <button
                      type="button"
                      className={cn(styles.actionLink, styles.actionDanger)}
                      onClick={() => openDeleteModal(t)}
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

      <Modal
        open={modalOpen}
        onClose={closeModal}
        title={editingTag ? `edit tag: #${editingTag.name}` : 'new tag'}
        confirmText="保存"
        onConfirm={saveTag}
      >
        <input
          ref={inputRef}
          className={styles.input}
          type="text"
          value={name}
          placeholder="标签名"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') saveTag();
          }}
        />
        {error && <div className={styles.error}>{error}</div>}
      </Modal>

      {/* ===== 删除标签确认弹窗 ===== */}
      <Modal
        open={deleteTarget !== null}
        onClose={closeDeleteModal}
        title="删除标签确认"
        confirmText="确认删除"
        confirmVariant="danger"
        disabled={deleting}
        loading={deleting}
        onConfirm={handleConfirmDelete}
      >
        {deleteTarget && (
          <Modal.Description>
            确定删除标签 <Modal.Highlight>#{deleteTarget.name}</Modal.Highlight>
            ？文章不再关联该标签。
          </Modal.Description>
        )}
      </Modal>

      {toast && <div className={styles.toast}>{toast}</div>}
    </div>
  );
}
