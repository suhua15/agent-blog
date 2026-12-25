'use client';
import { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { CheckCircle2, XCircle, ArrowRight, AlertTriangle } from 'lucide-react';
import Spinner from '@/components/ui/Spinner';
import styles from './index.module.css';

interface VerifyClientProps {
  token: string;
}

type Status = 'loading' | 'success' | 'error';

export default function VerifyClient({ token }: VerifyClientProps) {
  const [status, setStatus] = useState<Status>(() => (token ? 'loading' : 'error'));
  const [message, setMessage] = useState(() => (token ? '正在验证您的邮箱凭证，请稍候…' : '验证链接无效，缺少 Token 凭证'));
  const [userName, setUserName] = useState('');
  const verifiedRef = useRef(false);

  useEffect(() => {
    if (!token || verifiedRef.current) return;
    verifiedRef.current = true;

    async function verify() {
      try {
        const response = await fetch('/api/auth/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const data = await response.json();

        if (!response.ok || !data.ok) {
          setStatus('error');
          setMessage(data.msg || '邮箱验证失败或链接已失效');
          return;
        }

        setStatus('success');
        setUserName(data.user?.name || '');
        setMessage('邮箱验证成功！您的账号已正式激活并已自动登录。');
      } catch {
        setStatus('error');
        setMessage('网络连接异常，请检查网络后重试');
      }
    }

    verify();
  }, [token]);

  return (
    <div className={styles.container}>
      <div className={styles.verifyCard}>
        {status === 'loading' && (
          <>
            <div className={`${styles.iconBox} ${styles.loading}`}>
              <Spinner size={28} />
            </div>
            <h2 className={styles.title}>正在激活账号</h2>
            <p className={styles.message}>{message}</p>
          </>
        )}

        {status === 'success' && (
          <>
            <div className={`${styles.iconBox} ${styles.success}`}>
              <CheckCircle2 size={32} strokeWidth={2} />
            </div>
            <h2 className={styles.title}>
              欢迎加入，{userName ? <span className={styles.userName}>{userName}</span> : '朋友'}！
            </h2>
            <p className={styles.message}>{message}</p>
            <Link href="/" className={styles.actionButton}>
              进入博客首页 <ArrowRight size={16} strokeWidth={2} />
            </Link>
          </>
        )}

        {status === 'error' && (
          <>
            <div className={`${styles.iconBox} ${styles.error}`}>
              {message.includes('过期') ? (
                <AlertTriangle size={30} strokeWidth={2} />
              ) : (
                <XCircle size={30} strokeWidth={2} />
              )}
            </div>
            <h2 className={styles.title}>激活失败</h2>
            <p className={styles.message}>{message}</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
              <Link href="/register" className={styles.actionButton}>
                重新申请注册
              </Link>
              <Link href="/login" className={styles.secondaryButton}>
                返回登录页面
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
