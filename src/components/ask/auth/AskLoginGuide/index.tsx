'use client';

import { Lock, ArrowRight, Check } from 'lucide-react';
import Link from 'next/link';
import styles from './index.module.css';

export interface AskLoginGuideProps {
  quote?: string;
  heading?: string;
  articleSlug?: string;
}

const BENEFIT_ITEMS = [
  '终身 10,000 token 免费体验额度',
  '基于文章段落上下文连续多轮精准追问',
  '依据章节一键跳转定位与瞬闪高亮',
];

export default function AskLoginGuide({ articleSlug }: AskLoginGuideProps) {
  // 生成返回路径，支持保留阅读位置锚点
  const returnPath =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}${window.location.hash}`
      : articleSlug
        ? `/articles/${articleSlug}`
        : '/';

  const loginUrl = `/login?next=${encodeURIComponent(returnPath)}`;
  const registerUrl = `/register?next=${encodeURIComponent(returnPath)}`;

  return (
    <div className={styles.container}>
      {/* 居中登录引导卡片 */}
      <div className={styles.guideCard}>
        <div className={styles.iconWrapper}>
          <Lock size={26} strokeWidth={2} />
        </div>

        <h3 className={styles.title}>登录后即可开启 AI 划词问答</h3>
        <p className={styles.description}>
          新用户登录即享 10,000 token 免费体验额度，支持基于正文段落连续追问、定位依据章节。
        </p>

        {/* 核心特权清单 */}
        <div className={styles.benefitList}>
          {BENEFIT_ITEMS.map((item) => (
            <div key={item} className={styles.benefitItem}>
              <Check size={15} strokeWidth={2.5} className={styles.benefitCheck} />
              <span>{item}</span>
            </div>
          ))}
        </div>

        {/* 行动按钮组 */}
        <div className={styles.actions}>
          <a href={loginUrl} className={styles.loginButton}>
            <span>立即登录</span>
            <ArrowRight size={16} strokeWidth={2} />
          </a>
          <Link href={registerUrl} className={styles.registerLink}>
            还没有账号？免费注册
          </Link>
        </div>

        <div className={styles.ruleNote}>
          {'// 根据站点规则，未登录游客暂不开放免费问答通道'}
        </div>
      </div>
    </div>
  );
}
