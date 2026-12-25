'use client';
import { useState } from 'react';
import { KeyRound, Shield, Check, Mail, Lock } from 'lucide-react';
import Spinner from '@/components/ui/Spinner';
import type { SessionUser } from '@/types';
import styles from './index.module.css';

interface SecurityManagerProps {
  user: SessionUser;
}

export default function SecurityManager({ user }: SecurityManagerProps) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // 忘记密码发送重置邮件状态
  const [sendingReset, setSendingReset] = useState(false);
  const [resetSentMsg, setResetSentMsg] = useState('');

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!oldPassword || !newPassword || !confirmPassword) {
      setError('请填写所有密码字段');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    if (newPassword.length < 6) {
      setError('新密码长度至少为 6 位');
      return;
    }

    setBusy(true);
    setError('');
    setSuccess('');
    setResetSentMsg('');

    try {
      const response = await fetch('/api/user/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPassword, newPassword, confirmPassword }),
      });
      const data = await response.json();

      if (!response.ok || !data.ok) {
        setError(data.msg || '密码修改失败，请重试');
        setBusy(false);
        return;
      }

      setSuccess('✔ 密码修改成功！新密码已生效。');
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setBusy(false);
    } catch {
      setError('网络连接异常，请稍后重试');
      setBusy(false);
    }
  }

  async function handleSendResetEmail() {
    if (sendingReset) return;
    setSendingReset(true);
    setError('');
    setSuccess('');
    setResetSentMsg('');

    try {
      const response = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user.email }),
      });
      const data = await response.json();

      if (!response.ok || !data.ok) {
        setError(data.msg || '发送重置邮件失败，请稍后重试');
        setSendingReset(false);
        return;
      }

      setResetSentMsg(`✔ 重置邮件已发送至绑定邮箱（${user.email}），请前往查收！`);
      setSendingReset(false);
    } catch {
      setError('网络连接异常，请稍后重试');
      setSendingReset(false);
    }
  }

  return (
    <div className={styles.wrap}>
      {/* 个人基本信息卡片 */}
      <div className={styles.profileCard}>
        <div className={styles.avatarBox}>{user.name.slice(0, 1).toUpperCase()}</div>
        <div className={styles.profileMeta}>
          <div className={styles.nameRow}>
            <span className={styles.userName}>{user.name}</span>
            <span className={styles.roleBadge}>{user.role}</span>
          </div>
          <div className={styles.emailRow}>
            <Mail size={13} strokeWidth={1.8} />
            <span>{user.email}</span>
            <span className={styles.verifiedBadge}>
              <Check size={11} strokeWidth={2.5} /> 已验证
            </span>
          </div>
        </div>
      </div>

      {/* 修改密码表单卡片 */}
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <div className={styles.headerIcon}>
            <Lock size={20} strokeWidth={1.8} />
          </div>
          <div>
            <h3 className={styles.cardTitle}>修改账户密码</h3>
            <p className={styles.cardDesc}>更新您的登录凭证，建议定期更换密码以保障账号安全。</p>
          </div>
        </div>

        {error && <div className={styles.msgError}>{error}</div>}
        {success && <div className={styles.msgSuccess}>{success}</div>}
        {resetSentMsg && <div className={styles.msgSuccess}>{resetSentMsg}</div>}

        <form className={styles.form} onSubmit={handleSubmit} noValidate>
          <div className={styles.fieldGroup}>
            <div className={styles.labelRow}>
              <label className={styles.fieldLabel} htmlFor="oldPassword">
                当前原密码
              </label>
              <button
                type="button"
                className={styles.forgotLink}
                onClick={handleSendResetEmail}
                disabled={sendingReset}
              >
                {sendingReset ? '发送中…' : '忘记原密码？通过邮箱重置'}
              </button>
            </div>
            <input
              id="oldPassword"
              type="password"
              className={styles.input}
              placeholder="输入当前使用的密码"
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              autoComplete="current-password"
            />
          </div>

          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel} htmlFor="newPassword">
              新密码（至少 6 位）
            </label>
            <input
              id="newPassword"
              type="password"
              className={styles.input}
              placeholder="输入新密码"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
            />
          </div>

          <div className={styles.fieldGroup}>
            <label className={styles.fieldLabel} htmlFor="confirmPassword">
              确认新密码
            </label>
            <input
              id="confirmPassword"
              type="password"
              className={styles.input}
              placeholder="再次输入新密码"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
            />
          </div>

          <button type="submit" className={styles.submitButton} disabled={busy}>
            {busy ? (
              <>
                <Spinner size={16} /> 保存中…
              </>
            ) : (
              <>
                <KeyRound size={15} strokeWidth={2} /> 保存并更新密码
              </>
            )}
          </button>
        </form>

        <div className={styles.securityHint}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontWeight: 600,
              color: 'var(--text-dim)',
              marginBottom: 4,
            }}
          >
            <Shield size={14} /> 安全提示
          </div>
          <div>• 密码修改成功后，当前会话将继续保持登录，其他历史设备会话将自动清理。</div>
          <div>• 如遇忘记原密码，可通过已绑定的有效邮箱接收重置凭证一键重置。</div>
        </div>
      </div>
    </div>
  );
}
