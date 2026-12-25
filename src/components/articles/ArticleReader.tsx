'use client';
// /articles/[slug] 正文阅读器：Milkdown 所见即所得同款渲染 + 可收起目录 + 阅读设置悬浮球 + 上一篇/下一篇
// 阅读设置存 localStorage("suhua.reader")，目录收起状态存 localStorage("suhua.toc")
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowLeft, ArrowRight, MessageSquare, Settings, X } from 'lucide-react';
import Link from 'next/link';
import { cn } from '@/lib/utils/classNames';
import { LEAD_SECTION_LABEL } from '@/agent/tool/shared/contract';
import type { ReferenceCard } from '@/types';
import AskSelectionPopover, { type SelectionContext } from '@/components/ask/dialog/AskSelectionPopover';
import AskDialog from '@/components/ask/dialog/AskDialog';
import MilkdownViewer from '@/components/editor/MilkdownViewer';
import { toast } from '@/components/ui/Toast';
import styles from './ArticlesDetail.module.css';

const READER_KEY = 'suhua.reader';
const TOC_KEY = 'suhua.toc';
const READER_DEFAULTS = { w: 800, f: 16, lh: 1.8 };

function loadJson<T>(key: string, fallback: T): T {
  try {
    return Object.assign({}, fallback, JSON.parse(localStorage.getItem(key) || '{}'));
  } catch {
    return { ...fallback };
  }
}

const READER_ROWS: Array<{ key: 'w' | 'f' | 'lh'; label: string; options: Array<{ value: number; label: string }> }> = [
  {
    key: 'w',
    label: '文章宽度',
    options: [
      { value: 740, label: '窄' },
      { value: 800, label: '标准' },
      { value: 860, label: '宽' },
    ],
  },
  {
    key: 'f',
    label: '字体大小',
    options: [
      { value: 15, label: '小' },
      { value: 16, label: '标准' },
      { value: 18, label: '大' },
    ],
  },
  {
    key: 'lh',
    label: '行距',
    options: [
      { value: 1.6, label: '紧凑' },
      { value: 1.8, label: '标准' },
      { value: 2.0, label: '宽松' },
    ],
  },
];

function ReferenceCardView({ card, dir }: { card: ReferenceCard | null; dir: 'prev' | 'next' }) {
  if (!card) return null;
  return (
    <Link className={cn(styles.referenceCard, styles[dir])} href={`/articles/${card.slug}`}>
      <div className={styles.referenceDir}>
        {dir === 'prev' ? (
          <>
            <ArrowLeft size={14} strokeWidth={2.5} /> 上一篇
          </>
        ) : (
          <>
            下一篇 <ArrowRight size={14} strokeWidth={2.5} />
          </>
        )}
      </div>
      <div className={styles.referenceTitle}>{card.title}</div>
      <div className={styles.referenceDate}>{card.date.replace(/-/g, '.')}</div>
    </Link>
  );
}

export default function ArticleReader({
  content,
  prev,
  next,
  articleSlug,
  articleId,
}: {
  content: string;
  prev: ReferenceCard | null;
  next: ReferenceCard | null;
  /** 文章的对外地址（**只在页面 URL 里用**：未登录引导那条「看看这篇文章」的链接） */
  articleSlug?: string;
  /** 文章主键：问答请求关联文章用它（slug 唯一但可变，不进请求体） */
  articleId?: string;
}) {
  const articleRef = useRef<HTMLElement>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 初值必须是默认值：服务端读不到 localStorage，用存档当首帧会让 className 与服务端 HTML 对不上（hydration mismatch）
  const [reader, setReader] = useState(READER_DEFAULTS);
  const [tocItems, setTocItems] = useState<Array<{ id: string; text: string; depth: 1 | 2 | 3 | 4 }>>([]);
  const [activeId, setActiveId] = useState('');
  const [tocCollapsed, setTocCollapsed] = useState(false);
  const [fabIdle, setFabIdle] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askContext, setAskContext] = useState<{ quote?: string; heading?: string }>({});
  /** 正文图片放大预览：null = 关闭，否则记录当前放大的图片源与替代文本 */
  const [zoomedImage, setZoomedImage] = useState<{ src: string; alt: string } | null>(null);
  /** 预览内滚轮缩放倍数：1 = 原样，上限 3 倍 */
  const [zoomScale, setZoomScale] = useState(1);
  const lightboxRef = useRef<HTMLDivElement>(null);

  // 目录初始收起状态
  useEffect(() => {
    function sync() {
      try {
        setTocCollapsed(localStorage.getItem(TOC_KEY) === '1');
      } catch {
        /* ignore */
      }
    }
    sync();
  }, []);

  // 挂载后才读存储：首屏先按默认值渲染，随后用存档校正（与后台侧栏、目录收起同一条做法）
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReader(loadJson(READER_KEY, READER_DEFAULTS));
  }, []);

  // 阅读设置 → 应用宽度/字号/行距（只作用于正文列；底部三区跟随「正文 + 目录」整体宽度）
  useEffect(() => {
    const el = articleRef.current;
    if (el) {
      el.style.maxWidth = `${reader.w}px`;
      el.style.fontSize = `${reader.f}px`;
      el.style.lineHeight = String(reader.lh);
    }
  }, [reader]);

  // 构建 TOC + scroll-spy（在 Milkdown 渲染完成或正文挂载后）
  const setupToc = () => {
    const article = articleRef.current;
    if (!article) return;
    // 折叠块里的标题不进目录：它们默认收起，点进去看不到内容
    const heads = (Array.from(article.querySelectorAll('h1, h2, h3, h4')) as HTMLElement[]).filter(
      (heading) => !heading.closest('.milkdown-details'),
    );
    const levels = heads.map((h) => parseInt(h.tagName.replace(/^H/i, ''), 10) || 1);
    const minLevel = levels.length > 0 ? Math.min(...levels) : 1;

    setTocItems(
      heads.map((h, idx) => {
        if (!h.id) {
          h.id = `heading-${idx}-${h.textContent?.replace(/\s+/g, '-').toLowerCase() || 'section'}`;
        }
        const currentLevel = parseInt(h.tagName.replace(/^H/i, ''), 10) || 1;
        const relativeDepth = Math.min(4, Math.max(1, currentLevel - minLevel + 1)) as 1 | 2 | 3 | 4;
        return {
          id: h.id,
          text: h.textContent?.trim() || '',
          depth: relativeDepth,
        };
      }),
    );
    const spy = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (e.isIntersecting) setActiveId(e.target.id);
        }),
      { rootMargin: '-20% 0px -70% 0px' },
    );
    heads.forEach((h) => {
      if (h.id) spy.observe(h);
    });
    return () => spy.disconnect();
  };

  useEffect(() => {
    const cleanup = setupToc();
    return cleanup;
  }, []);

  function armIdle() {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setFabIdle(true), 3000);
  }
  function wake() {
    setFabIdle(false);
    armIdle();
  }
  useEffect(() => {
    armIdle();
    return () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, []);

  // 图片预览打开期间：锁定页面滚动，支持 Esc 关闭
  useEffect(() => {
    if (!zoomedImage) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setZoomedImage(null);
        setZoomScale(1);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [zoomedImage]);

  // 预览内滚轮缩放：必须用 non-passive 监听才能 preventDefault，倍数夹在 1~3
  useEffect(() => {
    const element = lightboxRef.current;
    if (!zoomedImage || !element) return;
    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.0015);
      setZoomScale((previous) => Math.min(3, Math.max(1, previous * factor)));
    }
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, [zoomedImage]);

  // 正文点击事件委托：命中 <img> 就打开放大预览（图片若包在链接里，顺手拦掉跳转）
  function handleArticleClick(event: MouseEvent<HTMLElement>) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const image = target.closest('img');
    if (!(image instanceof HTMLImageElement) || !image.src) return;
    event.preventDefault();
    setZoomScale(1);
    setZoomedImage({ src: image.src, alt: image.alt });
  }

  function updateReader(key: 'w' | 'f' | 'lh', value: number) {
    setReader((prev) => {
      const next = { ...prev, [key]: value };
      localStorage.setItem(READER_KEY, JSON.stringify(next));
      return next;
    });
    wake();
  }
  function resetReader() {
    setReader({ ...READER_DEFAULTS });
    localStorage.removeItem(READER_KEY);
    wake();
  }
  function toggleToc() {
    setTocCollapsed((c) => {
      const next = !c;
      localStorage.setItem(TOC_KEY, next ? '1' : '0');
      return next;
    });
  }
  function copyLink() {
    navigator.clipboard.writeText(window.location.href);
    toast.success('链接已复制到剪贴板');
  }

  /**
   * 打开问答弹窗的**唯一入口**（划词与「查看完整问答」两条路都走它）
   *
   * 未登录：照常打开，弹窗内的登录引导接手（`AskDialog` 已按 `useCurrentUser` 分流）；
   * 「能不能问」的判定在服务端（`handleAskStream` 的会话解析 + P0-25 的注册闸），这里不做任何拦截。
   */
  function openAsk(context: { quote?: string; heading?: string }) {
    setAskContext(context);
    setAskOpen(true);
  }

  function handleAsk(selectionContext: SelectionContext) {
    openAsk({ quote: selectionContext.quote, heading: selectionContext.heading });
  }

  function handleOpenFullAsk() {
    openAsk({});
  }

  /**
   * 本轮选区已被提问「消费」（`AskConversation` 在把选区挂上提问后回调一次）
   *
   * 选区是**一次性**的：它随那条提问进了气泡（引用行），也随请求进了库
   * （`user/message` 的 `selection`）。发完就清空，输入框上方的「待发选区」随之消失 ——
   * 留着会让人以为下一问还会引用同一段（而下一问其实不带选区了）。
   * 想继续锚定同一段就再划一次词；历史轮各自的引用仍留在气泡里。
   */
  function handleSelectionConsumed() {
    setAskContext({});
  }

  function handleNavigateHeading(targetHeading: string) {
    const article = articleRef.current;
    if (!article) return;
    const trimmedHeading = targetHeading.trim();
    // 「文首」没有标题元素可锚：滚到正文开头即可，不做整块高亮（整块高亮没有意义）
    if (trimmedHeading === LEAD_SECTION_LABEL) {
      article.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const heads = Array.from(article.querySelectorAll('h1, h2, h3, h4')) as HTMLElement[];
    const matched = heads.find(
      (h) => h.textContent?.replace(/^#+\s*/, '').trim() === trimmedHeading,
    );
    if (matched) {
      matched.scrollIntoView({ behavior: 'smooth', block: 'center' });
      matched.style.transition = 'background 0.3s ease';
      matched.style.background = 'color-mix(in srgb, var(--accent) 25%, transparent)';
      setTimeout(() => {
        matched.style.background = 'transparent';
      }, 1500);
    }
  }

  return (
    <>
      <div className={cn(styles.articleBody, tocCollapsed && styles.hasCollapsedToc)}>
        <AskSelectionPopover articleRef={articleRef} onAsk={handleAsk} />

        {/*
          只在打开时挂载：AskDialog 内部对 !isOpen 只是 `return null`，组件并不会卸载，
          state（尤其是 selectedSessionId）会跨「关闭 / 再打开」保留下来，
          导致换一段文字重新划词时直接续进上一次的会话。
          改为条件挂载后，每次打开都是一块全新的看板；
          上一次的记录仍可通过弹窗里的「历史问答」Tab 查看并继续对话。
        */}
        {askOpen && (
          <AskDialog
            isOpen={askOpen}
            onClose={() => setAskOpen(false)}
            quote={askContext.quote}
            heading={askContext.heading}
            articleSlug={articleSlug}
            articleId={articleId}
            onNavigateHeading={handleNavigateHeading}
            onSelectionConsumed={handleSelectionConsumed}
          />
        )}

        <article ref={articleRef} className={styles.article} onClick={handleArticleClick}>
          <MilkdownViewer content={content} onReady={setupToc} />
        </article>

        <div className={cn(styles.rightRail, tocCollapsed && styles.rightRailCollapsed)}>
          <aside className={cn(styles.toc, tocCollapsed && styles.tocCollapsed)}>
            <div className={styles.tocHead}>
              <span className={styles.tocTitle}>目录</span>
              <button
                type="button"
                className={styles.tocToggle}
                onClick={toggleToc}
                title={tocCollapsed ? '展开目录' : '收起目录'}
                aria-label={tocCollapsed ? '展开目录' : '收起目录'}
              >
                <span className={styles.tocChevron} />
              </button>
            </div>
            <div className={styles.tocLinks}>
              {tocItems.map((item) => (
                <a
                  key={item.id}
                  className={cn(
                    styles.tocLink,
                    item.depth === 2 && styles.tocDepth2,
                    item.depth === 3 && styles.tocDepth3,
                    item.depth === 4 && styles.tocDepth4,
                    activeId === item.id && styles.tocActive,
                  )}
                  href={`#${item.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    const target = document.getElementById(item.id);
                    if (target) {
                      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      setActiveId(item.id);
                    }
                  }}
                >
                  {item.text}
                </a>
              ))}
            </div>
          </aside>

          {/* 阅读设置浮动面板 */}
          <div
            className={cn(
              styles.settingsFab,
              fabIdle && styles.fabIdle,
              fabOpen && styles.fabOpen,
            )}
            onMouseEnter={wake}
            onMouseMove={wake}
          >
            <button
              type="button"
              className={styles.settingsToggle}
              onClick={() => {
                setFabOpen((o) => !o);
                wake();
              }}
              title="阅读设置"
              aria-label="阅读设置"
            >
              <Settings size={18} />
            </button>
            <div className={styles.settingsPanel}>
              <div className={styles.readerTitle}>阅读设置</div>
              {READER_ROWS.map((row) => (
                <div key={row.key} className={styles.readerRow}>
                  <span className={styles.readerLabel}>{row.label}</span>
                  <div className={styles.segmentGroup}>
                    {row.options.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={cn(reader[row.key] === opt.value && styles.segmentOn)}
                        onClick={() => updateReader(row.key, opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <button type="button" className={styles.readerReset} onClick={resetReader}>
                恢复默认
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 下方底栏与导航（移至 articleBody 外，不再撑大右侧悬浮轨道的活动高度） */}
      <div className={styles.articleBottom}>
        {/* 全文问答降级入口 */}
        <div className={styles.footAsk}>
          <MessageSquare size={16} className={styles.footAskTitle} />
          <span>阅读遇到疑问？可以直接就全文内容提问</span>
          <button className={styles.footAskButton} onClick={handleOpenFullAsk}>
            ❯ 和这篇文章聊聊
          </button>
        </div>

        <footer className={styles.articleFoot}>
          <div className={styles.articleFootBar}>
            <Link className={styles.backHome} href="/articles">
              <ArrowLeft size={14} strokeWidth={2} /> 返回文章目录
            </Link>
            <span className={styles.share}>
              分享{' '}
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  copyLink();
                }}
              >
                复制链接
              </a>
            </span>
          </div>
        </footer>

        {(prev || next) && (
          <nav className={styles.referenceNav}>
            <ReferenceCardView card={prev} dir="prev" />
            <ReferenceCardView card={next} dir="next" />
          </nav>
        )}
      </div>

      {/* 正文图片放大预览：点遮罩或图片本身关闭，Esc 同样关闭；图片统一不发 Referer，避免图床防盗链 403 */}
      {zoomedImage && (
        <div
          ref={lightboxRef}
          className={styles.lightbox}
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          onClick={() => {
            setZoomedImage(null);
            setZoomScale(1);
          }}
        >
          <button
            type="button"
            className={styles.lightboxClose}
            aria-label="关闭图片预览"
            title="关闭 (Esc)"
            onClick={() => {
              setZoomedImage(null);
              setZoomScale(1);
            }}
            autoFocus
          >
            <X size={20} strokeWidth={2} />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element -- 外部图片域名不可枚举且必须带 referrerpolicy */}
          <img
            className={styles.lightboxImage}
            src={zoomedImage.src}
            alt={zoomedImage.alt}
            referrerPolicy="no-referrer"
            style={{ transform: `scale(${zoomScale})` }}
          />
        </div>
      )}
    </>
  );
}
