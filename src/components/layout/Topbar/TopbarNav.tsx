'use client';
// 顶栏导航（客户端）：登录态由服务端传入的 user 决定显隐；退出调用 /api/auth/logout
import { Briefcase, FileText, LogIn, LogOut, Mail, MessageCircle, Settings, User } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { SessionUser } from '@/types';
import styles from './index.module.css';

interface TopbarNavProps {
  user: SessionUser | null;
  /** 库里是否有项目：没有就不渲染「项目」入口，避免跳到空区块 */
  showProjects: boolean;
}

export default function TopbarNav({ user, showProjects }: TopbarNavProps) {
  const router = useRouter();

  async function logout() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // 即使请求失败也清理本地状态并回首页
    }
    // refresh 会重新渲染根布局的 Topbar 服务端组件，读到已失效的会话
    router.push('/');
    router.refresh();
  }

  const isAdmin = user?.role === 'admin';

  return (
    <nav className={styles.nav}>
      <Link href="/#articles">
        <span className={styles.num}>
          <FileText size={14} strokeWidth={2} />
        </span>
        文章
      </Link>
      {showProjects && (
        <Link href="/#projects">
          <span className={styles.num}>
            <Briefcase size={14} strokeWidth={2} />
          </span>
          项目
        </Link>
      )}
      <Link href="/#about">
        <span className={styles.num}>
          <User size={14} strokeWidth={2} />
        </span>
        关于
      </Link>
      <Link href="/#contact">
        <span className={styles.num}>
          <Mail size={14} strokeWidth={2} />
        </span>
        联系
      </Link>
      {user ? (
        <>
          {isAdmin ? (
            <Link href="/admin?menu=dash">
              <span className={styles.num}>
                <Settings size={14} strokeWidth={2} />
              </span>
              管理后台
            </Link>
          ) : (
            <Link href="/admin?menu=mycomments">
              <span className={styles.num}>
                <MessageCircle size={14} strokeWidth={2} />
              </span>
              我的评论
            </Link>
          )}
          <a
            href="#"
            onClick={(event) => {
              event.preventDefault();
              logout();
            }}
          >
            <span className={styles.num}>
              <LogOut size={14} strokeWidth={2} />
            </span>
            退出
          </a>
        </>
      ) : (
        <Link href="/login">
          <span className={styles.num}>
            <LogIn size={14} strokeWidth={2} />
          </span>
          登录
        </Link>
      )}
    </nav>
  );
}
