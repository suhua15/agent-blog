'use client';

import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import Spinner from '@/components/ui/Spinner';
import AuthField from '../../AuthField';
import EmailSentCard from '../../cards/EmailSentCard';
import authStyles from '../../cards/AuthCard/index.module.css';
import styles from './index.module.css';

/** 忘记密码表单：输入邮箱 -> 发送重置邮件 -> 60s 冷却重发 */
export default function ForgotPasswordForm() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentSuccess, setSentSuccess] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim()) {
      setError('请输入注册邮箱');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await response.json();

      if (!response.ok || !data.ok) {
        setError(data.msg || '发送重置邮件失败，请稍后重试');
        setBusy(false);
        return;
      }

      setSentSuccess(true);
      setBusy(false);
    } catch {
      setError('网络连接异常，请稍后重试');
      setBusy(false);
    }
  }

  async function handleResend(): Promise<{ ok: boolean; message?: string }> {
    const response = await fetch('/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      return { ok: false, message: data.msg || '重新发送失败，请稍后再试' };
    }
    return { ok: true, message: '重置邮件已重新发送！' };
  }

  if (sentSuccess) {
    return (
      <EmailSentCard
        title="重置邮件已发送"
        email={email}
        expiresInText="1 小时"
        description={
          <>
            我们已向 <span style={{ color: 'var(--accent)', fontWeight: 600, fontFamily: 'var(--mono)' }}>{email}</span> 发送了重置密码链接。请前往邮箱查收并重置密码。
          </>
        }
        onResend={handleResend}
        onBack={() => {
          setSentSuccess(false);
          setError('');
        }}
      />
    );
  }

  return (
    <form className={styles.form} onSubmit={handleSubmit} noValidate>
      {error && (
        <div className={authStyles.error} role="alert">
          {error}
        </div>
      )}
      <AuthField
        id="email"
        label="注册邮箱 EMAIL"
        type="email"
        placeholder="you@example.com"
        autoComplete="email"
        value={email}
        onChange={setEmail}
      />
      <button className={authStyles.submit} type="submit" disabled={busy}>
        {busy ? (
          <>
            <Spinner size={16} /> 发送中…
          </>
        ) : (
          <>
            发送重置链接 <ArrowRight size={14} strokeWidth={2} />
          </>
        )}
      </button>
    </form>
  );
}
