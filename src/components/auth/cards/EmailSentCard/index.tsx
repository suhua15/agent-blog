'use client';

import { useState, useEffect, useRef, type ReactNode } from 'react';
import { Mail, RefreshCw } from 'lucide-react';
import Spinner from '@/components/ui/Spinner';
import authStyles from '../AuthCard/index.module.css';
import styles from './index.module.css';

interface EmailSentCardProps {
  title: string;
  email: string;
  description?: ReactNode;
  expiresInText: string;
  /** 重新发送处理函数，返回成功状态及提示消息 */
  onResend: () => Promise<{ ok: boolean; message?: string }>;
  /** 修改邮箱回调 */
  onBack: () => void;
}

/** 邮件发送成功提示卡片：统一展示发送状态、有效期提示及 60s 倒计时重发逻辑 */
export default function EmailSentCard({
  title,
  email,
  description,
  expiresInText,
  onResend,
  onBack,
}: EmailSentCardProps) {
  const [cooldownSeconds, setCooldownSeconds] = useState(60);
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState('');
  const [error, setError] = useState('');

  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // 60s 倒计时
  useEffect(() => {
    if (cooldownSeconds > 0) {
      timerRef.current = setTimeout(() => {
        setCooldownSeconds((previous) => previous - 1);
      }, 1000);
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [cooldownSeconds]);

  async function handleResend() {
    if (cooldownSeconds > 0 || resending) return;
    setResending(true);
    setResendMessage('');
    setError('');

    try {
      const result = await onResend();
      if (!result.ok) {
        setError(result.message || '重新发送失败，请稍后再试');
      } else {
        setResendMessage(result.message || '邮件已重新发送！');
        setCooldownSeconds(60);
      }
    } catch {
      setError('网络错误，请稍后重试');
    } finally {
      setResending(false);
    }
  }

  return (
    <div className={styles.sentCard}>
      <div className={styles.iconWrapper}>
        <Mail size={26} strokeWidth={1.8} />
      </div>
      <h3 className={styles.sentTitle}>{title}</h3>
      <p className={styles.sentDesc}>
        {description || (
          <>
            我们已向 <span className={styles.highlightEmail}>{email}</span> 发送了邮件，请前往邮箱查收。
          </>
        )}
      </p>

      {error && (
        <div className={authStyles.error} role="alert" style={{ width: '100%', marginBottom: 12 }}>
          {error}
        </div>
      )}
      {resendMessage && (
        <div className={authStyles.success} style={{ width: '100%', marginBottom: 12 }}>
          {resendMessage}
        </div>
      )}

      <div className={styles.sentHintBox}>
        <div>
          • 邮件链接有效期为 <strong>{expiresInText}</strong>
        </div>
        <div>• 如未收到，请检查邮箱的“垃圾邮件”分类</div>
      </div>

      <div className={styles.actionRow}>
        <button
          type="button"
          className={styles.resendButton}
          onClick={handleResend}
          disabled={cooldownSeconds > 0 || resending}
        >
          {resending ? (
            <>
              <Spinner size={14} /> 发送中
            </>
          ) : cooldownSeconds > 0 ? (
            `重新发送 (${cooldownSeconds}s)`
          ) : (
            <>
              <RefreshCw size={14} /> 重新发送
            </>
          )}
        </button>
        <button type="button" className={styles.backButton} onClick={onBack}>
          修改邮箱
        </button>
      </div>
    </div>
  );
}
