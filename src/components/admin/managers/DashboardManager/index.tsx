'use client';
// 后台仪表盘：统计卡 + 最近文章 + 访问趋势（真实 PV）+ 快捷操作
// 数据来自 GET /api/admin/dashboard（聚合接口，proxy + 内部 admin 双重校验）。
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils/classNames';
import styles from './index.module.css';

interface RecentArticle {
  id: string;
  slug: string;
  title: string;
  published: boolean;
  createdAt: string;
}
interface TrendBucket {
  label: string;
  count: number;
}
interface TopArticle {
  id: string;
  slug: string;
  title: string;
  published: boolean;
  views: number;
}
interface DashboardData {
  stats: {
    publishedArticles: number;
    draftArticles: number;
    totalComments: number;
    pendingComments: number;
    articlesThisMonth: number;
    visit30d: number;
    visitPrev30d: number;
  };
  recentArticles: RecentArticle[];
  topArticles: TopArticle[];
  trend: TrendBucket[];
}

export default function DashboardManager({
  onNew,
  onEdit,
  onManage,
}: {
  onNew: () => void;
  onEdit: (id: string) => void;
  onManage: () => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/dashboard');
        if (res.ok && !cancelled) setData((await res.json()) as DashboardData);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data) {
    return <div className={styles.loading}>仪表盘加载中…</div>;
  }

  const { stats, recentArticles, topArticles, trend } = data;
  const maxCount = Math.max(...trend.map((t) => t.count), 1);
  const visitDelta = (pct: number | null) => {
    if (pct === null) return { text: '— 暂无对比', cls: 'flat' };
    if (pct > 0) return { text: `▲ ${pct.toFixed(1)}%`, cls: 'up' };
    if (pct < 0) return { text: `▼ ${Math.abs(pct).toFixed(1)}%`, cls: 'flat' };
    return { text: '— 持平', cls: 'flat' };
  };
  const visitPct = stats.visitPrev30d === 0 ? null : ((stats.visit30d - stats.visitPrev30d) / stats.visitPrev30d) * 100;
  const visit = visitDelta(visitPct);

  return (
    <div className={styles.container}>
      <div className={styles.statGrid}>
        <div className={styles.stat}>
          <div className={styles.statLabel}>已发布文章</div>
          <div className={styles.statNum}>
            <em>{stats.publishedArticles}</em>
          </div>
          <div className={cn(styles.statDelta, styles.up)}>▲ 本月 +{stats.articlesThisMonth}</div>
        </div>
        <div className={styles.stat}>
          <div className={styles.statLabel}>草稿箱</div>
          <div className={styles.statNum}>{stats.draftArticles}</div>
          <div className={cn(styles.statDelta, styles.flat)}>— 等待打磨</div>
        </div>
        <div className={styles.stat}>
          <div className={styles.statLabel}>评论总数</div>
          <div className={styles.statNum}>{stats.totalComments}</div>
          <div className={cn(styles.statDelta, styles.flat)}>待审核 {stats.pendingComments}</div>
        </div>
        <div className={styles.stat}>
          <div className={styles.statLabel}>近 30 日访问</div>
          <div className={styles.statNum}>
            <em>{stats.visit30d}</em>
          </div>
          <div className={cn(styles.statDelta, visit.cls === 'up' ? styles.up : styles.flat)}>{visit.text}</div>
        </div>
      </div>

      <div className={styles.dashRow}>
        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <span className={styles.panelTitle}>最近文章</span>
            <span className={styles.panelRight}>最新 5 条</span>
          </div>
          {recentArticles.length === 0 ? (
            <div className={styles.empty}>还没有文章，点「+ 写文章」开始写作。</div>
          ) : (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>标题</th>
                  <th>状态</th>
                  <th>日期</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {recentArticles.map((article) => (
                  <tr key={article.id}>
                    <td className={styles.tableTitle}>
                      {article.published ? (
                        <Link className={styles.titleLink} href={`/articles/${article.slug}`}>
                          {article.title}
                        </Link>
                      ) : (
                        article.title
                      )}
                    </td>
                    <td>
                      <span className={cn(styles.statusPill, article.published ? styles.statusPub : styles.statusDraft)}>
                        {article.published ? '已发布' : '草稿'}
                      </span>
                    </td>
                    <td className={styles.date}>{article.createdAt}</td>
                    <td className={styles.actions}>
                      <button type="button" className={styles.actionLink} onClick={() => onEdit(article.id)}>
                        编辑
                      </button>
                      {article.published && (
                        <Link className={styles.actionLink} href={`/articles/${article.slug}`}>
                          查看
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className={styles.rightColumn}>
          <div className={styles.panel}>
            <div className={styles.panelHeader}>
              <span className={styles.panelTitle}>访问趋势</span>
              <span className={styles.panelRight}>近 7 日 PV</span>
            </div>
            <div className={styles.panelBody}>
              <div className={styles.bars}>
                {trend.map((bucket) => (
                  <div
                    key={bucket.label}
                    className={styles.bar}
                    style={{ height: `${(bucket.count / maxCount) * 100}%` }}
                  >
                    <span className={styles.barValue}>{bucket.count}</span>
                  </div>
                ))}
              </div>
              <div className={styles.barLabels}>
                {trend.map((bucket) => (
                  <span key={bucket.label}>{bucket.label}</span>
                ))}
              </div>
            </div>
          </div>

          <div className={styles.panel}>
            <div className={styles.panelHeader}>
              <span className={styles.panelTitle}>快捷操作</span>
            </div>
            <div className={styles.panelBody}>
              <div className={styles.quickActions}>
                <button type="button" className={styles.primaryButton} onClick={onNew}>
                  + 写文章
                </button>
                <button type="button" className={styles.ghostButton} onClick={onManage}>
                  管理文章
                </button>
                <Link className={styles.ghostButton} href="/" target="_blank">
                  预览站点
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className={styles.topPanel}>
        <div className={styles.panelHeader}>
          <span className={styles.panelTitle}>最热文章</span>
          <span className={styles.panelRight}>按累计浏览量 TOP 5</span>
        </div>
        {topArticles.every((article) => article.views === 0) ? (
          <div className={styles.empty}>暂无浏览数据，去前台多逛逛吧。</div>
        ) : (
          <ol className={styles.topList}>
            {topArticles.map((article, index) => (
              <li key={article.id} className={styles.topItem}>
                <span className={styles.topRank}>{String(index + 1).padStart(2, '0')}</span>
                {article.published ? (
                  <Link className={styles.topTitle} href={`/articles/${article.slug}`} target="_blank">
                    {article.title}
                  </Link>
                ) : (
                  <span className={styles.topTitle}>{article.title}</span>
                )}
                <span className={styles.topViews}>{article.views}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
