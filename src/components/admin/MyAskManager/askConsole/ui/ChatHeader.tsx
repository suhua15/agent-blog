'use client';

import Link from 'next/link';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import type { ConsoleSessionItem } from '../types';
import styles from '../../index.module.css';

interface ChatHeaderProps {
  session: ConsoleSessionItem | null;
}

export default function ChatHeader({ session }: ChatHeaderProps) {
  return (
    <div className={styles.chatHeader}>
      <div className={styles.headerLeft}>
        {session?.articleSlug ? (
          <Link href={`/articles/${session.articleSlug}`} className={styles.backArticleLink} target="_blank" rel="noreferrer">
            <ArrowLeft size={13} />
            <span>返回文章</span>
            <ExternalLink size={11} />
          </Link>
        ) : null}

        {session?.heading && (
          <span className={`${styles.headerChip} ${styles.headerChipAccent}`}>
            引用 · <b>§ {session.heading}</b>
          </span>
        )}

        {session?.articleTitle ? (
          <span className={styles.headerChip}>文章 · {session.articleTitle}</span>
        ) : (
          <span className={styles.headerChip}>控制台自由问答</span>
        )}
      </div>
    </div>
  );
}
