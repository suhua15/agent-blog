'use client';
// 后台用户管理：状态与角色筛选（全部/活跃/封禁/管理员含计数）+ 搜索 + 用户表格 + 二次确认与封禁弹窗（时长颗粒度/封禁理由）+ Toast
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import Modal from '@/components/ui/Modal';
import styles from './index.module.css';

interface AdminUserItem {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'user';
  banned: boolean;
  bannedUntil: string | null;
  banReason: string | null;
  commentsCount: number;
  createdAt: string;
  lastActive: string | null;
  isSelf: boolean;
}

type Filter = 'all' | 'active' | 'banned' | 'admin';
type BanDuration = '2h' | '3d' | '7d' | 'forever';

const FILTERS: Filter[] = ['all', 'active', 'banned', 'admin'];
const FILTER_LABEL: Record<Filter, string> = {
  all: '全部用户',
  active: '活跃',
  banned: '封禁',
  admin: '管理员',
};

const DURATION_OPTIONS: { key: BanDuration; label: string }[] = [
  { key: '2h', label: '2 小时' },
  { key: '3d', label: '3 天' },
  { key: '7d', label: '7 天' },
  { key: 'forever', label: '永久封禁' },
];

const DEFAULT_BAN_REASON = '系统判定存在风险，自动封禁。';

const AVATAR_CLASSES = [styles.avatar1, styles.avatar2, styles.avatar3, styles.avatar4, styles.avatar5];

function getAvatarClass(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash + name.charCodeAt(i)) % AVATAR_CLASSES.length;
  }
  return AVATAR_CLASSES[hash];
}

function getAvatarText(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  return trimmed.slice(0, 2).toUpperCase();
}

export default function UsersManager() {
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 封禁弹窗状态
  const [banModalOpen, setBanModalOpen] = useState(false);
  const [targetUser, setTargetUser] = useState<AdminUserItem | null>(null);
  const [banDuration, setBanDuration] = useState<BanDuration>('forever');
  const [banReason, setBanReason] = useState(DEFAULT_BAN_REASON);
  const [submitting, setSubmitting] = useState(false);

  // 解封确认弹窗状态
  const [unbanModalOpen, setUnbanModalOpen] = useState(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3000);
  }, []);

  const refreshUsers = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/users');
      if (response.ok) {
        setUsers((await response.json()) as AdminUserItem[]);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch('/api/admin/users');
        if (response.ok && !cancelled) {
          setUsers((await response.json()) as AdminUserItem[]);
        }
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
    const counter: Record<Filter, number> = {
      all: users.length,
      active: 0,
      banned: 0,
      admin: 0,
    };
    users.forEach((user) => {
      if (user.role === 'admin') counter.admin++;
      if (user.banned) counter.banned++;
      else counter.active++;
    });
    return counter;
  }, [users]);

  const visibleUsers = useMemo(() => {
    return users.filter((user) => {
      // 筛选分类
      if (filter === 'active' && user.banned) return false;
      if (filter === 'banned' && !user.banned) return false;
      if (filter === 'admin' && user.role !== 'admin') return false;

      // 关键字搜索
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        const matchesName = user.name.toLowerCase().includes(query);
        const matchesEmail = user.email.toLowerCase().includes(query);
        if (!matchesName && !matchesEmail) return false;
      }

      return true;
    });
  }, [users, filter, searchQuery]);

  function openBanModal(user: AdminUserItem) {
    if (user.isSelf) {
      showToast('不能封禁当前登录管理员自身');
      return;
    }
    setTargetUser(user);
    setBanDuration('forever');
    setBanReason(DEFAULT_BAN_REASON);
    setBanModalOpen(true);
  }

  function closeBanModal() {
    setBanModalOpen(false);
    setTargetUser(null);
  }

  function openUnbanModal(user: AdminUserItem) {
    if (user.isSelf) {
      showToast('不能对自己执行此操作');
      return;
    }
    setTargetUser(user);
    setUnbanModalOpen(true);
  }

  function closeUnbanModal() {
    setUnbanModalOpen(false);
    setTargetUser(null);
  }

  async function handleConfirmBan() {
    if (!targetUser || submitting) return;
    setSubmitting(true);
    try {
      const response = await fetch(`/api/admin/users/${targetUser.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          banned: true,
          duration: banDuration,
          reason: banReason.trim() || DEFAULT_BAN_REASON,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (data.ok) {
        showToast(`✕ 已封禁用户 ${targetUser.name}`);
        closeBanModal();
        await refreshUsers();
      } else {
        showToast(data.msg || '封禁操作失败');
      }
    } catch {
      showToast('网络异常，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmUnban() {
    if (!targetUser || submitting) return;
    setSubmitting(true);
    try {
      const response = await fetch(`/api/admin/users/${targetUser.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ banned: false }),
      });
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; msg?: string };
      if (data.ok) {
        showToast(`✔ 已解除对 ${targetUser.name} 的封禁`);
        closeUnbanModal();
        await refreshUsers();
      } else {
        showToast(data.msg || '解封操作失败');
      }
    } catch {
      showToast('网络异常，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className={styles.container}>
      {/* ===== 工具栏 ===== */}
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

        <div className={styles.searchWrapper}>
          <span className={styles.searchIcon}>
            <Search size={14} strokeWidth={2} />
          </span>
          <input
            type="text"
            className={styles.searchInput}
            placeholder="搜索昵称、邮箱…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
      </div>

      {/* ===== 用户列表面板 ===== */}
      <div className={styles.panel}>
        <div className={styles.panelHead}>
          <span className={styles.panelTitle}>用户列表</span>
          <span className={styles.panelRight}>共 {visibleUsers.length} 位用户 · 数据实时读写</span>
        </div>

        {visibleUsers.length === 0 ? (
          <div className={styles.empty}>暂无匹配的用户</div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>用户</th>
                <th>角色</th>
                <th>评论数</th>
                <th>注册时间</th>
                <th>最近活跃</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleUsers.map((user) => (
                <tr key={user.id}>
                  <td>
                    <div className={styles.userCell}>
                      <div className={cn(styles.avatar, getAvatarClass(user.name))}>{getAvatarText(user.name)}</div>
                      <div>
                        <div className={styles.userName}>{user.name}</div>
                        <div className={styles.userEmail}>{user.email}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={cn(styles.statusPill, user.role === 'admin' ? styles.pillAdmin : styles.pillUser)}>
                      {user.role === 'admin' ? '管理员' : '普通用户'}
                    </span>
                  </td>
                  <td>{user.commentsCount}</td>
                  <td className={styles.date}>{user.createdAt}</td>
                  <td className={styles.date}>{user.lastActive || '—'}</td>
                  <td>
                    {user.banned ? (
                      <span
                        className={cn(styles.statusPill, styles.pillBanned)}
                        title={`原因: ${user.banReason || '无'}\n解封时间: ${user.bannedUntil || '永久封禁'}`}
                      >
                        封禁{user.bannedUntil ? ` (${user.bannedUntil.split(' ')[0]})` : ''}
                      </span>
                    ) : (
                      <span className={cn(styles.statusPill, styles.pillActive)}>正常</span>
                    )}
                  </td>
                  <td className={styles.actions}>
                    {user.isSelf ? (
                      <span className={styles.selfBadge}>本人</span>
                    ) : (
                      <button
                        type="button"
                        className={cn(styles.actionLink, !user.banned && styles.actionDanger)}
                        onClick={() => (user.banned ? openUnbanModal(user) : openBanModal(user))}
                      >
                        {user.banned ? '解除封禁' : '封禁'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* ===== 封禁弹窗 ===== */}
      {targetUser && (
        <Modal
          open={banModalOpen}
          onClose={closeBanModal}
          title="封禁用户确认"
          confirmText="确认封禁"
          confirmVariant="danger"
          disabled={submitting}
          loading={submitting}
          onConfirm={handleConfirmBan}
        >
          <Modal.Description>
            确定要封禁用户 <Modal.Highlight>{targetUser.name}</Modal.Highlight>（{targetUser.email}）吗？
          </Modal.Description>

          <div className={styles.formField}>
            <label className={styles.fieldLabel}>封禁时长</label>
            <div className={styles.segmentGroup}>
              {DURATION_OPTIONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={cn(styles.segmentButton, banDuration === item.key && styles.segmentButtonOn)}
                  onClick={() => setBanDuration(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.formField}>
            <label className={styles.fieldLabel}>封禁理由</label>
            <textarea
              className={styles.textarea}
              value={banReason}
              placeholder="请输入封禁理由…"
              onChange={(event) => setBanReason(event.target.value)}
            />
          </div>

          <Modal.Hint>提示：封禁后该用户所有活跃会话将即刻失效下线，且封禁期间无法发表评论或登录。</Modal.Hint>
        </Modal>
      )}

      {/* ===== 解封弹窗 ===== */}
      {targetUser && (
        <Modal
          open={unbanModalOpen}
          onClose={closeUnbanModal}
          title="解除封禁确认"
          confirmText="确认解封"
          confirmVariant="primary"
          disabled={submitting}
          loading={submitting}
          onConfirm={handleConfirmUnban}
        >
          <Modal.Description>
            确定解除对用户 <Modal.Highlight>{targetUser.name}</Modal.Highlight>（{targetUser.email}）的封禁吗？
          </Modal.Description>
          <Modal.Hint>解封后，该用户将恢复正常登录与发表评论权限。</Modal.Hint>
        </Modal>
      )}

      {/* ===== Toast ===== */}
      {toast && <div className={styles.toast}>{toast}</div>}
    </div>
  );
}
