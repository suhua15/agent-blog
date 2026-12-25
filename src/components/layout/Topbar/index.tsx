// 顶栏（服务端组件）：会话由 (site)/layout 统一读取后传入，登录态由 TopbarNav 按 user 显隐「工作台 / 登录 / 退出」
// —— 与 SessionProvider 共用同一次读取，避免同一次请求里查两遍会话。
import Link from 'next/link';
import { site } from '@/config/site';
import type { SessionUser } from '@/types';
import Logo from '@/components/brand/Logo';
import Clock from '../Clock';
import ThemeToggle from '../ThemeToggle';
import TopbarNav from './TopbarNav';
import styles from './index.module.css';

export default function Topbar({ user, showProjects }: { user: SessionUser | null; showProjects: boolean }) {
  return (
    <header className={styles.topbar}>
      <div className={`wrap ${styles.inner}`}>
        {/* 品牌 mark：随主题自动换色（Logo 组件走 CSS 变量） */}
        <Link href="/" className={styles.brandMark} aria-label={site.name}>
          <Logo size={26} />
        </Link>
        <TopbarNav user={user} showProjects={showProjects} />
        <ThemeToggle />
        <Clock />
      </div>
    </header>
  );
}
