import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { prisma } from '@/lib/prisma';
import Pill from '@/components/ui/Pill';
import Reveal from '@/components/ui/Reveal';
import SectionHeading from '@/components/ui/SectionHeading';
import styles from './index.module.css';

/** 首页文章列表：从数据库读取已发布文章 */
export default async function ArticlesSection() {
  const articles = await prisma.article.findMany({
    where: { published: true },
    include: { tags: { include: { tag: true } } },
    orderBy: { createdAt: 'desc' },
  });

  return (
    <section className="section" id="articles">
      <Reveal>
        <SectionHeading hash="#" title="recent_posts" path="~/posts/latest" />
      </Reveal>

      {articles.map((article) => (
        <Reveal key={article.slug}>
          <a className={styles.article} href={`/articles/${article.slug}`}>
            <span className={styles.date}>{article.createdAt.toISOString().slice(0, 10)}</span>
            <span className={styles.mid}>
              <span className={styles.title}>{article.title}</span>
              <span className={styles.tags}>
                {article.tags.map(({ tag }) => (
                  <Pill key={tag.name}>{tag.name}</Pill>
                ))}
              </span>
            </span>
            <span className={styles.arrow}>
              <ArrowRight size={14} strokeWidth={2} />
            </span>
          </a>
        </Reveal>
      ))}

      <Link className={styles.more} href="/articles">
        查看全部文章
      </Link>
    </section>
  );
}
