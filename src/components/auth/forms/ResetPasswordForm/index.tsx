'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { KeyRound, ArrowRight, CheckCircle2, AlertTriangle } from 'lucide-react';
import Spinner from '@/components/ui/Spinner';
import AuthField from '../../AuthField';
import authStyles from '../../cards/AuthCard/index.module.css';

interface ResetPasswordFormProps {
  token: string;
}

/** 重置密码落地表单：校验 token -> 输入并确认新密码 -> POST /api/auth/reset-password */
export default function ResetPasswordForm({ token }: ResetPasswordFormProps) {
  const router = useRouter();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  if (!token) {
    return (
      <div style={{ textAlign: 'center', padding: '16px 0' }}>
        <div style={{ color: 'var(--danger)', marginBottom: 12 }}>
          <AlertTriangle size={36} strokeWidth={2} style={{ display: 'inline-block' }} />
        </div>
        <h3 style={{ fontSize: 16, color: 'var(--text)', marginBottom: 8 }}>重置链接无效</h3>
        <p style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 20 }}>
          缺少重置凭据 Token，请确认邮件中的链接完整性或重新申请重置。
        </p>
        <Link
          href="/auth/forgot-password"
          className={authStyles.submit}
          style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
        >
          重新申请重置
        </Link>
      </div>
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!newPassword || !confirmPassword) {
      setError('请填写新密码并确认');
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

    try {
      const response = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword, confirmPassword }),
      });
      const data = await response.json();

      if (!response.ok || !data.ok) {
        setError(data.msg || '重置密码失败，请重新申请');
        setBusy(false);
        return;
      }

      setSuccess('✔ 密码重置成功！正在为您自动登录并跳转…');
      setTimeout(() => {
        router.push('/');
      }, 1000);
    } catch {
      setError('网络连接异常，请稍后重试');
      setBusy(false);
    }
  }

  if (success) {
    return (
      <div style={{ textAlign: 'center', padding: '16px 0' }}>
        <div style={{ color: 'var(--accent)', marginBottom: 12 }}>
          <CheckCircle2 size={36} strokeWidth={2} style={{ display: 'inline-block' }} />
        </div>
        <h3 style={{ fontSize: 16, color: 'var(--text)', marginBottom: 8 }}>重置成功</h3>
        <p style={{ fontSize: 13, color: 'var(--text-dim)' }}>{success}</p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      {error && (
        <div className={authStyles.error} role="alert">
          {error}
        </div>
      )}
      <AuthField
        id="newPassword"
        label="新密码 NEW PASSWORD（至少 6 位）"
        type="password"
        placeholder="••••••••"
        autoComplete="new-password"
        value={newPassword}
        onChange={setNewPassword}
      />
      <AuthField
        id="confirmPassword"
        label="确认新密码 CONFIRM PASSWORD"
        type="password"
        placeholder="再输一次"
        autoComplete="new-password"
        value={confirmPassword}
        onChange={setConfirmPassword}
      />
      <button className={authStyles.submit} type="submit" disabled={busy}>
        {busy ? (
          <>
            <Spinner size={16} /> 提交中…
          </>
        ) : (
          <>
            <KeyRound size={15} strokeWidth={2} /> 重置密码并登录 <ArrowRight size={14} strokeWidth={2} />
          </>
        )}
      </button>
    </form>
  );
}
