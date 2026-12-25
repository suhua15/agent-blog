import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { getAdminUser } from '@/lib/auth';
import type { ReferenceCard } from '@/types';
import Pill from '@/components/ui/Pill';
import ArticleReader from '@/components/articles/ArticleReader';
import ArticleComments from '@/components/articles/ArticleComments';
import styles from '@/components/articles/ArticlesDetail.module.css';

export async function generateStaticParams() {
  const articles = await prisma.article.findMany({
    where: { published: true },
    select: { slug: true },
  });
  return articles.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  // 元信息是**公开**的（任何访客 / 搜索引擎 / 链接预览都会读到），只许用已发布正文；
  // 草稿正文只在管理员的 ?preview 渲染路径里出现，不能出现在这里
  const article = await prisma.article.findUnique({
    where: { slug },
    select: { title: true, content: true, published: true, createdAt: true },
  });
  if (!article || !article.published) return {};
  const description = article.content
    .replace(/[#*_`>\-\[\]()]/g, '')
    .trim()
    .slice(0, 120);
  return {
    title: article.title,
    description,
    openGraph: {
      title: article.title,
      description,
      type: 'article',
      publishedTime: article.createdAt.toISOString(),
    },
  };
}

function toCard(article?: { slug: string; title: string; createdAt: Date }): ReferenceCard | null {
  if (!article) return null;
  return { slug: article.slug, title: article.title, date: article.createdAt.toISOString().slice(0, 10) };
}

/** /articles/[slug] 文章详情：标题/元信息 + Markdown 正文 + 目录 + 阅读设置 + 讨论区 */
export default async function Page(props: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ preview?: string; articleId?: string }>;
}) {
  const { slug } = await props.params;
  const searchParams = props.searchParams ? await props.searchParams : undefined;
  const isPreviewParam = searchParams?.preview === '1' || searchParams?.preview === 'true';
  const previewArticleId = searchParams?.articleId;

  const article = await prisma.article.findUnique({
    where: { slug },
    include: { tags: { include: { tag: true } } },
  });
  if (!article) notFound();

  // 权限与草稿校验：
  // 1. 如果文章未发布（published = false），必须是管理员权限才允许查看；
  // 2. 如果带有 ?preview 参数，且为管理员，则展示最新草稿内容（draftContent || content）并附带预览横幅；
  // 3. 普通访客访问未发布文章，直接返回无权限提示。
  const admin = await getAdminUser();
  const isDraftMode = !article.published || isPreviewParam;

  if (isDraftMode && !admin) {
    return (
      <main className="wrap">
        <div style={{ padding: '80px 0', textAlign: 'center' }}>
          <h1 style={{ fontSize: '24px', marginBottom: '16px', color: 'var(--text)' }}>🔒 暂无访问权限</h1>
          <p style={{ color: 'var(--muted)', fontSize: '14px', marginBottom: '24px' }}>
            该文章处于草稿或未发布状态，仅管理员登录后可预览。
          </p>
          <Link
            href="/articles"
            style={{
              display: 'inline-block',
              padding: '8px 18px',
              borderRadius: '6px',
              background: 'var(--accent)',
              color: 'var(--on-accent)',
              textDecoration: 'none',
              fontSize: '13px',
              fontFamily: 'var(--mono)',
            }}
          >
            返回文章列表
          </Link>
        </div>
      </main>
    );
  }

  // 管理员预览模式下优先展示草稿正文
  const renderContent = admin && (isPreviewParam || !article.published) ? article.draftContent || article.content : article.content;
  // 草稿标题同样只在管理员预览/未发布路径出现，公开页与元信息只认 title
  const renderTitle = admin && isDraftMode ? article.draftTitle ?? article.title : article.title;

  const all = await prisma.article.findMany({
    where: { published: true },
    select: { slug: true, title: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const idx = all.findIndex((p) => p.slug === slug);
  const prev = toCard(all[idx - 1]);
  const next = toCard(all[idx + 1]);

  const plain = renderContent.replace(/[#*_`>\-\[\]()]/g, '').replace(/\s+/g, '');
  const wordCount = plain.length;
  const readMin = Math.max(1, Math.ceil(wordCount / 400));
  const date = article.createdAt.toISOString().slice(0, 10);

  return (
    <main className="wrap">
      {admin && isDraftMode && (
        <div
          style={{
            margin: '24px 0 0',
            padding: '10px 16px',
            background: 'var(--accent-07)',
            border: '1px solid var(--accent-25)',
            borderRadius: '8px',
            fontSize: '13px',
            color: 'var(--accent)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontFamily: 'var(--mono)',
          }}
        >
          <span>👁️ 当前处于管理员预览模式（{!article.published ? '未发布草稿' : '包含未发布草稿修改'}）</span>
          <Link
            href={previewArticleId || article?.id ? `/admin?menu=editor&id=${previewArticleId || article.id}` : `/admin?menu=articles`}
            style={{ color: 'var(--accent)', textDecoration: 'underline', fontSize: '12px' }}
          >
            返回后台
          </Link>
        </div>
      )}

      <header className={styles.articleHead}>
        <div className={styles.crumb}>
          <Link href="/">~/blog</Link>
          <span className={styles.crumbSep}>/</span>
          <Link href="/articles">articles</Link>
          <span className={styles.crumbSep}>/</span>
          <span className={styles.crumCurrent}>{article.slug}</span>
        </div>
        <h1 className={styles.title}>{renderTitle}</h1>
        <div className={styles.meta}>
          <span className={styles.metaItem}>
            日期 <b>{date}</b>
          </span>
          <span className={styles.metaItem}>
            阅读 <b>{readMin} min</b>
          </span>
          <span className={styles.metaItem}>
            字数 <b>≈ {wordCount}</b>
          </span>
          <span className={styles.metaTags}>
            {article.tags.map(({ tag }) => (
              <Pill key={tag.name}>{tag.name}</Pill>
            ))}
          </span>
        </div>
      </header>

      <ArticleReader
        content={renderContent}
        prev={prev}
        next={next}
        articleSlug={article.slug}
        articleId={article.id}
      />
      {article.published && <ArticleComments articleId={article.id} slug={article.slug} />}
    </main>
  );
}
