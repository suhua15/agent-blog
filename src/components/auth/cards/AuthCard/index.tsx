import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './index.module.css';

interface AuthCardProps {
  barLabel: string;
  title: string;
  desc: string;
  otherHref: string;
  otherLabel: ReactNode;
  children: ReactNode;
}

/** 认证页终端卡片：标题栏（红绿灯+路径）+ 标题/描述 + 表单体 + 底部链接 */
export default function AuthCard({ barLabel, title, desc, otherHref, otherLabel, children }: AuthCardProps) {
  return (
    <div className={styles.card}>
      <div className={styles.bar}>
        <div className="tlights">
          <i></i>
          <i></i>
          <i></i>
        </div>
        <span className={styles.barLabel}>{barLabel}</span>
      </div>
      <div className={styles.body}>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.desc}>{desc}</p>
        {children}
        <div className={styles.links}>
          <Link href="/" className={styles.back}>
            <ArrowLeft size={14} strokeWidth={2} /> 返回首页
          </Link>
          <Link href={otherHref} className={styles.other}>
            {otherLabel}
          </Link>
        </div>
      </div>
    </div>
  );
}
