'use client';
// 归档页实时搜索：防抖更新 URL `?q=`，可分享/被搜索引擎收录
import { Search, X } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils/classNames';
import styles from './ArticlesArchive.module.css';

const DEBOUNCE_MS = 250;

export default function ArchiveSearch({ initialQ }: { initialQ: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const inputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [value, setValue] = useState(initialQ);
  const [prevQ, setPrevQ] = useState(initialQ);
  // 服务端 searchParams 变化（如翻页/前进后退）时同步输入框（渲染期调整，避免 effect 级联渲染）
  if (prevQ !== initialQ) {
    setPrevQ(initialQ);
    setValue(initialQ);
  }

  function push(next: string) {
    const params = new URLSearchParams();
    const trimmed = next.trim();
    if (trimmed) params.set('q', trimmed);
    router.replace(`${pathname}${params.toString() ? `?${params.toString()}` : ''}`);
  }

  function onChange(next: string) {
    setValue(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => push(next), DEBOUNCE_MS);
  }

  function clear() {
    setValue('');
    if (timer.current) clearTimeout(timer.current);
    router.replace(pathname);
    inputRef.current?.focus();
  }

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  return (
    <div className={cn(styles.search, value && styles.hasVal)}>
      <span className={styles.searchIcon}>
        <Search size={16} strokeWidth={1.8} />
      </span>
      <input
        ref={inputRef}
        className={styles.searchInput}
        type="text"
        value={value}
        placeholder="搜索标题或标签…（如 rust、缓存）"
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
      <button className={styles.clear} title="清除" onClick={clear}>
        <X size={14} strokeWidth={2} />
      </button>
    </div>
  );
}
