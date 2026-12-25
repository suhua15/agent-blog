'use client';
import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils/classNames';
import styles from './index.module.css';

interface AuthFieldProps {
  id: string;
  label: string;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  value: string;
  onChange: (value: string) => void;
  extra?: ReactNode;
  /** 密码类字段：在输入框右侧渲染显隐切换按钮 */
  revealable?: boolean;
}

/** 认证表单字段：小写标签（支持右侧额外操作）+ 输入框（受控）+ 可选密码显隐 */
export default function AuthField({
  id,
  label,
  type = 'text',
  placeholder,
  autoComplete,
  value,
  onChange,
  extra,
  revealable = false,
}: AuthFieldProps) {
  const [revealed, setRevealed] = useState(false);

  return (
    <div className={styles.field}>
      <div className={styles.labelRow}>
        <label className={styles.label} htmlFor={id}>
          {label}
        </label>
        {extra && <div className={styles.extra}>{extra}</div>}
      </div>
      <div className={styles.inputWrap}>
        <input
          id={id}
          className={cn(styles.input, revealable && styles.inputWithReveal)}
          type={revealable && revealed ? 'text' : type}
          placeholder={placeholder}
          autoComplete={autoComplete}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        {revealable && (
          <button
            type="button"
            className={styles.revealButton}
            aria-label={revealed ? '隐藏密码' : '显示密码'}
            aria-pressed={revealed}
            title={revealed ? '隐藏密码' : '显示密码'}
            // 鼠标点击不抢输入框焦点，切完还能接着输入
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setRevealed((current) => !current)}
          >
            {revealed ? <Eye size={16} strokeWidth={1.8} /> : <EyeOff size={16} strokeWidth={1.8} />}
          </button>
        )}
      </div>
    </div>
  );
}
