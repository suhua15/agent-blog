import type { ReactNode } from 'react';
import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import Pill from '@/components/ui/Pill';
import ArchiveSearch from '@/components/articles/ArchiveSearch';
import styles from '@/components/articles/ArticlesArchive.module.css';

const PAGE_SIZE = 8;

function asYear(article: { createdAt: Date }) {
  return article.createdAt.toISOString().slice(0, 4);
}

/** /articles 文章归档：年份分组 + 搜索 + 分页（内容从 DB 读） */
export default async function Page(props: PageProps<'/articles'>) {
  const sp = await props.searchParams;
  const rawPage = Number(sp.page);
  const currentPage = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
  const q = (typeof sp.q === 'string' ? sp.q : '').trim();

  const articles = await prisma.article.findMany({
    where: {
      published: true,
      ...(q && {
        OR: [{ title: { contains: q } }, { tags: { some: { tag: { name: { contains: q } } } } }],
      }),
    },
    include: { tags: { include: { tag: true } } },
    orderBy: { createdAt: 'desc' },
  });

  const totalCount = articles.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const start = (safePage - 1) * PAGE_SIZE;
  const slice = articles.slice(start, start + PAGE_SIZE);

  const hrefFor = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (p > 1) params.set('page', String(p));
    const qs = params.toString();
    return `/articles${qs ? `?${qs}` : ''}`;
  };

  // 当前页内按年份分段（组头显示该年全量计数，与设计一致）
  const rows: ReactNode[] = [];
  let lastYear: string | null = null;
  for (const article of slice) {
    const year = asYear(article);
    if (year !== lastYear) {
      const yearCount = articles.filter((p) => asYear(p) === year).length;
      rows.push(
        <div className={styles.year} key={`year-${year}`}>
          <span className={styles.yearNum}>{year}</span>
          <span className={styles.yearCount}>{yearCount} 篇</span>
        </div>,
      );
      lastYear = year;
    }
    rows.push(
      <Link className={styles.article} key={article.slug} href={`/articles/${article.slug}`}>
        <span className={styles.articleDate}>{article.createdAt.toISOString().slice(0, 10)}</span>
        <span className={styles.articleTitle}>{article.title}</span>
        <span className={styles.articleTags}>
          {article.tags.map(({ tag }) => (
            <Pill key={tag.name}>{tag.name}</Pill>
          ))}
        </span>
      </Link>,
    );
  }

  return (
    <main className="wrap">
      <header className={styles.pageHead}>
        <div className={styles.crumb}>
          <Link href="/">~/blog</Link>
          <span className={styles.sep}>/</span>
          <span className={styles.current}>articles</span>
        </div>
        <h1 className={styles.headTitle}>
          全部文章
          <span className={styles.count}>[{totalCount}]</span>
        </h1>
        <p className={styles.desc}>按年份归档 · 可搜索标题与标签 · 写过的字，都在这里。</p>
        <ArchiveSearch initialQ={q} />
      </header>

      {totalCount === 0 ? (
        <div className={styles.empty}>
          没有匹配「<b className={styles.emptyQuery}>{q || '…'}</b>」的文章，换个关键词试试
        </div>
      ) : (
        rows
      )}

      <div className={styles.pager}>
        {safePage > 1 ? (
          <Link className={styles.pageButton} href={hrefFor(safePage - 1)}>
            ‹ 上一页
          </Link>
        ) : (
          <span className={`${styles.pageButton} ${styles.pageButtonDisabled}`}>‹ 上一页</span>
        )}
        <span className={styles.pageInfo}>
          {safePage} / {totalPages}
        </span>
        {safePage < totalPages ? (
          <Link className={styles.pageButton} href={hrefFor(safePage + 1)}>
            下一页 ›
          </Link>
        ) : (
          <span className={`${styles.pageButton} ${styles.pageButtonDisabled}`}>下一页 ›</span>
        )}
      </div>

      <Link className={styles.backHome} href="/">
        返回首页
      </Link>
    </main>
  );
}
