'use client';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import type { FormEvent } from 'react';
import Spinner from '@/components/ui/Spinner';
import AuthField from '../../AuthField';
import authStyles from '../../cards/AuthCard/index.module.css';
import styles from './index.module.css';

interface LoginFormProps {
  next: string;
}

/** 登录表单：POST /api/auth/login，成功后整页跳转到 next（服务端已校验为站内相对路径） */
export default function LoginForm({ next }: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!email.trim() || !password) {
      setError('请填写邮箱和密码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        setError(data.msg || '登录失败，请稍后再试');
        setBusy(false);
        return;
      }
      // 整页跳转：保证 Topbar / 后台守卫读到最新服务端会话
      window.location.assign(next);
    } catch {
      setError('网络错误，请稍后再试');
      setBusy(false);
    }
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
        label="邮箱 EMAIL"
        type="email"
        placeholder="you@example.com"
        autoComplete="email"
        value={email}
        onChange={setEmail}
      />

      <AuthField
        id="password"
        label="密码 PASSWORD"
        type="password"
        placeholder="••••••••"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        revealable
        extra={
          <Link href="/auth/forgot-password" className={styles.forgotLink}>
            忘记密码？
          </Link>
        }
      />

      <button className={authStyles.submit} type="submit" disabled={busy}>
        {busy ? (
          <>
            <Spinner size={16} /> 登录中
          </>
        ) : (
          <>
            登录 <ArrowRight size={14} strokeWidth={2} />
          </>
        )}
      </button>
      {process.env.NODE_ENV !== 'production' && (
        <div className={authStyles.hint}>
          演示账号：<b>suhua@admin.dev</b> / <b>admin123</b>
        </div>
      )}
    </form>
  );
}
