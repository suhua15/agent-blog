'use client';

import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import Spinner from '@/components/ui/Spinner';
import AuthField from '../../AuthField';
import EmailSentCard from '../../cards/EmailSentCard';
import authStyles from '../../cards/AuthCard/index.module.css';
import styles from './index.module.css';

interface RegisterFormProps {
  next?: string;
}

/** 注册表单：校验 -> 发送验证邮件 -> 展示查收邮件与倒计时重发卡片 */
export default function RegisterForm({}: RegisterFormProps = {}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentSuccess, setSentSuccess] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !email || !password || !confirm) {
      setError('请填写完整信息');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    if (password.length < 6) {
      setError('密码至少 6 位');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        setError(data.msg || '注册申请提交失败，请稍后再试');
        setBusy(false);
        return;
      }

      setSentSuccess(true);
      setBusy(false);
    } catch {
      setError('网络错误，请稍后再试');
      setBusy(false);
    }
  }

  async function handleResend(): Promise<{ ok: boolean; message?: string }> {
    const response = await fetch('/api/auth/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      return { ok: false, message: data.msg || '重新发送失败，请稍后再试' };
    }
    return { ok: true, message: '验证邮件已重新发送！' };
  }

  // 状态 1：已发送邮件等待激活卡片
  if (sentSuccess) {
    return (
      <EmailSentCard
        title="验证邮件已发送"
        email={email}
        expiresInText="1 小时"
        description={
          <>
            我们已向 <span style={{ color: 'var(--accent)', fontWeight: 600, fontFamily: 'var(--mono)' }}>{email}</span>{' '}
            发送了一封激活邮件。请前往邮箱点击链接以完成注册。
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

  // 状态 2：填写注册表单
  return (
    <form className={styles.form} onSubmit={handleSubmit} noValidate>
      {error && (
        <div className={authStyles.error} role="alert">
          {error}
        </div>
      )}
      <AuthField
        id="name"
        label="用户名 NAME"
        placeholder="你的昵称"
        autoComplete="nickname"
        value={name}
        onChange={setName}
      />
      <AuthField
        id="email"
        label="邮箱 EMAIL"
        type="email"
        placeholder="you@example.com"
        autoComplete="email"
        value={email}
        onChange={setEmail}
      />
      <AuthField
        id="password"
        label="密码 PASSWORD（至少 6 位）"
        type="password"
        placeholder="••••••••"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        revealable
      />
      <AuthField
        id="confirm"
        label="确认密码 CONFIRM"
        type="password"
        placeholder="再输一次"
        autoComplete="new-password"
        value={confirm}
        onChange={setConfirm}
        revealable
      />
      <button className={authStyles.submit} type="submit" disabled={busy}>
        {busy ? (
          <>
            <Spinner size={16} /> 提交中
          </>
        ) : (
          <>
            发送激活邮件 <ArrowRight size={14} strokeWidth={2} />
          </>
        )}
      </button>
    </form>
  );
}
