'use client';
// 深浅色主题切换：写入 <html data-theme>，全站 CSS 变量自动换肤
// 状态记忆在 localStorage('suhua.theme')；初始主题由 layout.tsx 内联脚本先行设置（防闪烁）
import { Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import styles from './index.module.css';

type Theme = 'dark' | 'light';

const THEME_KEY = 'suhua.theme';

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('dark');

  useEffect(() => {
    // 与 layout 内联脚本保持一致：读 localStorage，无记录则深色
    const saved = localStorage.getItem(THEME_KEY);
    const initial: Theme = saved === 'light' ? 'light' : 'dark';
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTheme(initial);
    document.documentElement.setAttribute('data-theme', initial);
  }, [theme]);

  function toggle() {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(THEME_KEY, next);
  }

  // 深色模式显示 Sun（点击切浅色）；浅色模式显示 Moon（点击切深色）
  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      className={styles.toggle}
      onClick={toggle}
      title={isDark ? '切换到浅色主题' : '切换到深色主题'}
      aria-label={isDark ? '切换到浅色主题' : '切换到深色主题'}
    >
      {isDark ? <Sun size={16} strokeWidth={2} /> : <Moon size={16} strokeWidth={2} />}
    </button>
  );
}
