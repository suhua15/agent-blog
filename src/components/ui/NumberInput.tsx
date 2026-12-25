'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import styles from './NumberInput.module.css';

interface NumberInputProps {
  value: number;
  /** 解析结果：空 / 非法一律回传 `NaN`（由调用方决定怎么判与怎么提示） */
  onChange: (next: number) => void;
  /** 允许小数（折算系数、单价）；默认只收整数 */
  allowDecimal?: boolean;
  /** 步进按钮的步长；缺省整数 1、小数 0.1 */
  step?: number;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}

/** 千分位显示（`2,000,000`）；小数原样保留、不补零 */
function formatNumber(value: number): string {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 6 });
}

/** 解析草稿：去掉千分位逗号后仍不是数 ⇒ `NaN`（含空串 —— 空是「还没填」，不是 0） */
function parseNumber(raw: string, allowDecimal: boolean): number {
  const cleaned = raw.replace(/,/g, '').trim();
  if (cleaned === '') return Number.NaN;
  const parsed = allowDecimal ? Number.parseFloat(cleaned) : Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function countDecimals(value: number): number {
  const text = String(value);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * 数字输入框基元：显示带千分位、编辑中保留原样（否则光标乱跳）、边打边回传解析结果（实时预览照旧跟手）。
 * 上下箭头是**自绘**的（`type="number"` 与千分位不兼容，所以没有了浏览器那对默认按钮），样式走主题 token。
 */
export default function NumberInput({
  value,
  onChange,
  allowDecimal = false,
  step,
  className,
  placeholder,
  disabled,
  ariaLabel,
}: NumberInputProps) {
  // 非 null = 正在编辑：显示草稿（含逗号、末尾小数点），别用格式化值覆盖用户的手打内容
  const [draft, setDraft] = useState<string | null>(null);
  // 步进的**待定值**：同一任务里连点两下时，两次都基于最新待定值起算，否则会丢一步（对外只通过 onChange 报数）
  const pendingStepRef = useRef<number | null>(null);
  const stride = step ?? (allowDecimal ? 0.1 : 1);
  const display = draft ?? (Number.isFinite(value) ? formatNumber(value) : '');

  useEffect(() => {
    pendingStepRef.current = null;
  }, [value]);

  const handleChange = (raw: string) => {
    // 只留数字 / 逗号 / 小数点（粘贴与输入法可能塞进别的字符；负数不在本组件的语义里）
    const cleaned = raw.replace(allowDecimal ? /[^\d.,]/g : /[^\d,]/g, '');
    setDraft(cleaned);
    const parsed = parseNumber(cleaned, allowDecimal);
    if (cleaned !== '' && Number.isNaN(parsed)) return; // 半截输入（如「.」）先不动外部值
    onChange(parsed);
  };

  /** 步进：空 / NaN 从 0 起算；按步长与当前值里较细的小数位收一次，免得 0.1+0.2 那种浮点尾巴 */
  const nudge = (direction: 1 | -1) => {
    const base = pendingStepRef.current ?? (Number.isFinite(value) ? value : 0);
    const decimals = Math.min(Math.max(countDecimals(stride), countDecimals(base)), 6);
    const next = Number((base + direction * stride).toFixed(decimals));
    pendingStepRef.current = next;
    setDraft(null);
    onChange(next);
  };

  return (
    <div className={cn(styles.wrapper, className)}>
      <input
        type="text"
        inputMode={allowDecimal ? 'decimal' : 'numeric'}
        autoComplete="off"
        className={styles.input}
        value={display}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={() => setDraft(null)}
      />
      <span className={styles.steppers}>
        <button
          type="button"
          className={styles.stepButton}
          aria-label="增加"
          disabled={disabled}
          onClick={() => nudge(1)}
        >
          <ChevronUp size={11} />
        </button>
        <button
          type="button"
          className={styles.stepButton}
          aria-label="减少"
          disabled={disabled}
          onClick={() => nudge(-1)}
        >
          <ChevronDown size={11} />
        </button>
      </span>
    </div>
  );
}
