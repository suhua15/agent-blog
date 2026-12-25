'use client';
// 后台项目管理：项目表格（名称/语言/描述/标签/创建时间）+ 新建/编辑弹窗 + 删除确认
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils/classNames';
import Modal from '@/components/ui/Modal';
import MultiSelect, { type MultiSelectOption } from '@/components/ui/MultiSelect';
import styles from './index.module.css';

interface AdminProject {
  id: string;
  slug: string;
  name: string;
  lang: string;
  desc: string;
  url: string;
  tags: { id: string; name: string }[];
  createdAt: string;
}

interface ProjectForm {
  name: string;
  slug: string;
  lang: string;
  desc: string;
  url: string;
  tags: string[];
}

const EMPTY_FORM: ProjectForm = { name: '', slug: '', lang: '', desc: '', url: '', tags: [] };

export default function ProjectsManager() {
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [tagOptions, setTagOptions] = useState<MultiSelectOption[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  /** 正在编辑的项目；null = 新建 */
  const [editingProject, setEditingProject] = useState<AdminProject | null>(null);
  const [form, setForm] = useState<ProjectForm>(EMPTY_FORM);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  /** 删除二次确认弹窗的目标项目；null = 弹窗关闭 */
  const [deleteTarget, setDeleteTarget] = useState<AdminProject | null>(null);
  const [deleting, setDeleting] = useState(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [projectsRes, tagsRes] = await Promise.all([
          fetch('/api/admin/projects'),
          fetch('/api/admin/tags'),
        ]);
        if (cancelled) return;
        if (projectsRes.ok) setProjects((await projectsRes.json()) as AdminProject[]);
        if (tagsRes.ok) {
          const data = (await tagsRes.json()) as Array<{ name: string }>;
          if (Array.isArray(data)) {
            setTagOptions(data.map((item) => ({ value: item.name, label: `#${item.name}` })));
          }
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (formOpen) setTimeout(() => nameInputRef.current?.focus(), 60);
  }, [formOpen]);

  function showToast(message: string) {
    setToast(message);
    setTimeout(() => setToast(''), 3000);
  }

  function openCreate() {
    setEditingProject(null);
    setForm(EMPTY_FORM);
    setError('');
    setFormOpen(true);
  }

  function openEdit(project: AdminProject) {
    setEditingProject(project);
    setForm({
      name: project.name,
      slug: project.slug,
      lang: project.lang,
      desc: project.desc,
      url: project.url,
      tags: project.tags.map((tag) => tag.name),
    });
    setError('');
    setFormOpen(true);
  }

  function closeForm() {
    if (saving) return; // 提交中不许关窗，避免状态错乱
    setFormOpen(false);
    setError('');
  }

  function updateForm(patch: Partial<ProjectForm>) {
    setForm((prev) => ({ ...prev, ...patch }));
  }

  async function refresh() {
    try {
      const res = await fetch('/api/admin/projects');
      if (res.ok) setProjects((await res.json()) as AdminProject[]);
    } catch {
      /* ignore */
    }
  }

  async function saveProject() {
    if (saving) return;
    const name = form.name.trim();
    const slug = form.slug.trim();
    if (!name) {
      setError('项目名称不能为空');
      return;
    }
    if (!slug) {
      setError('URL 别名不能为空');
      return;
    }
    setSaving(true);
    try {
      const payload = { name, slug, lang: form.lang.trim(), desc: form.desc.trim(), url: form.url.trim(), tags: form.tags };
      const res = editingProject
        ? await fetch(`/api/admin/projects/${editingProject.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        : await fetch('/api/admin/projects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (data.ok) {
        setFormOpen(false);
        showToast(editingProject ? `✔ 项目 ${name} 已保存` : `✔ 项目 ${name} 已创建`);
        await refresh();
      } else {
        setError(data.msg || '保存失败');
      }
    } catch {
      setError('网络异常，请稍后再试');
    } finally {
      setSaving(false);
    }
  }

  function openDeleteModal(project: AdminProject) {
    setDeleteTarget(project);
  }

  function closeDeleteModal() {
    if (deleting) return;
    setDeleteTarget(null);
  }

  async function confirmDeleteProject() {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/projects/${target.id}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (data.ok) {
        setProjects((prev) => prev.filter((project) => project.id !== target.id));
        showToast(`✕ 项目 ${target.name} 已删除`);
      } else {
        showToast(data.msg || '删除失败');
      }
    } catch {
      showToast('网络异常，请稍后再试');
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  }

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        <span className={cn(styles.filter, styles.filterOn)}>全部 {projects.length}</span>
        <button type="button" className={cn(styles.filter, styles.primaryButton)} onClick={openCreate}>
          + 新建项目
        </button>
      </div>

      <div className={styles.panel}>
        {projects.length === 0 ? (
          <div className={styles.empty}>还没有项目，点「+ 新建项目」添加第一个。</div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>#</th>
                <th>项目</th>
                <th>语言</th>
                <th>描述</th>
                <th>链接</th>
                <th>标签</th>
                <th>创建时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project, index) => (
                <tr key={project.id}>
                  <td className={styles.index}>{String(index + 1).padStart(2, '0')}</td>
                  <td>
                    <div className={styles.projectCell}>
                      <span className={styles.name}>{project.name}</span>
                      <span className={styles.slug}>/{project.slug}</span>
                    </div>
                  </td>
                  <td className={styles.lang}>{project.lang || '—'}</td>
                  <td className={styles.descCell} title={project.desc}>
                    {project.desc || '—'}
                  </td>
                  <td>
                    {project.url ? (
                      <a
                        className={styles.linkCell}
                        href={project.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={project.url}
                      >
                        {project.url}
                      </a>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <div className={styles.tagList}>
                      {project.tags.map((tag) => (
                        <span key={tag.id} className={styles.tagPill}>
                          {tag.name}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className={styles.date}>{project.createdAt}</td>
                  <td className={styles.actions}>
                    <button type="button" className={styles.actionLink} onClick={() => openEdit(project)}>
                      编辑
                    </button>
                    <button
                      type="button"
                      className={cn(styles.actionLink, styles.actionDanger)}
                      onClick={() => openDeleteModal(project)}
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

      {/* ===== 新建 / 编辑项目弹窗 ===== */}
      <Modal
        open={formOpen}
        onClose={closeForm}
        title={editingProject ? `edit project: ${editingProject.name}` : 'new project'}
        confirmText={saving ? '保存中' : '保存'}
        loading={saving}
        onConfirm={saveProject}
      >
        <div className={styles.field}>
          <label className={styles.label} htmlFor="project-name">
            项目名称
          </label>
          <input
            id="project-name"
            ref={nameInputRef}
            className={styles.input}
            type="text"
            value={form.name}
            placeholder="kvstore"
            onChange={(event) => updateForm({ name: event.target.value })}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="project-slug">
            URL 别名
          </label>
          <input
            id="project-slug"
            className={styles.input}
            type="text"
            value={form.slug}
            placeholder="kvstore"
            onChange={(event) => updateForm({ slug: event.target.value })}
          />
          <div className={styles.fieldHint}>全站唯一；建议英文小写与短横线。</div>
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="project-url">
            跳转链接
          </label>
          <input
            id="project-url"
            className={styles.input}
            type="text"
            value={form.url}
            placeholder="https://github.com/... 或 /projects/kvstore"
            onChange={(event) => updateForm({ url: event.target.value })}
          />
          <div className={styles.fieldHint}>
            首页卡片点击后跳转；留空则卡片不可点击。站内路径以 / 开头，外部地址以 http(s):// 开头。
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="project-lang">
            语言 / 技术栈
          </label>
          <input
            id="project-lang"
            className={styles.input}
            type="text"
            value={form.lang}
            placeholder="Go"
            onChange={(event) => updateForm({ lang: event.target.value })}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="project-desc">
            描述
          </label>
          <textarea
            id="project-desc"
            className={styles.textarea}
            rows={3}
            value={form.desc}
            placeholder="一句话说明它做什么。"
            onChange={(event) => updateForm({ desc: event.target.value })}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label}>标签</label>
          <MultiSelect
            options={tagOptions}
            value={form.tags}
            onChange={(tags) => updateForm({ tags })}
            placeholder="选择或输入新标签..."
            allowCreate
          />
        </div>

        {error && <div className={styles.error}>{error}</div>}
      </Modal>

      {/* ===== 删除项目二次确认弹窗 ===== */}
      <Modal
        open={deleteTarget !== null}
        onClose={closeDeleteModal}
        title="删除项目确认"
        confirmText={deleting ? '删除中' : '确认删除'}
        confirmVariant="danger"
        loading={deleting}
        onConfirm={confirmDeleteProject}
      >
        {deleteTarget && (
          <>
            <Modal.Description>
              确定要删除项目 <Modal.Highlight>{deleteTarget.name}</Modal.Highlight> 吗？
            </Modal.Description>
            <Modal.Hint>提示：删除操作不可撤销，首页的项目卡片会立即消失。</Modal.Hint>
          </>
        )}
      </Modal>

      {toast && <div className={styles.toast}>{toast}</div>}
    </div>
  );
}
