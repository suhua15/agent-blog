'use client';
// 后台写文章：沉浸式编辑器 + 操作条挂进 AdminShell 顶栏 + 右侧滑出设置抽屉 + 左侧可呼出 Markdown 源码栏 + 自动防抖保存草稿
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CloudOff, Copy, Eye, FileCode, Globe, HelpCircle, RotateCcw, Settings, Tag } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import { isPlaceholderSlug, makePlaceholderSlug } from '@/lib/site/slug';
import MilkdownWrapper, { type MilkdownHandle, type OutlineItem } from '@/components/editor/MilkdownWrapper';
import Spinner from '@/components/ui/Spinner';
import Modal from '@/components/ui/Modal';
import MultiSelect, { type MultiSelectOption } from '@/components/ui/MultiSelect';
import { toast } from '@/components/ui/Toast';
import styles from './index.module.css';

/** 线上正式版本快照：判断这次编辑相对线上有没有真改动，也是「恢复线上」要回到的状态。 */
interface OnlineSnapshot {
  title: string;
  slug: string;
  content: string;
  tags: string[];
}

/** 停手多久后落库（防抖）。 */
const SAVE_DEBOUNCE_MS = 3000;
/** 持续输入时的最长攒批：超过这个时长必须落一次库。 */
const SAVE_MAX_WAIT_MS = 10_000;

/** 本次编辑是否与线上快照完全一致（正文 / 标题 / slug / 标签逐项比）。 */
function isSameAsOnlineSnapshot(
  markdown: string,
  title: string,
  slug: string,
  tags: string[],
  snapshot: OnlineSnapshot,
) {
  const tagsEqual =
    tags.length === snapshot.tags.length && tags.every((tag, index) => tag === snapshot.tags[index]);
  return (
    markdown === snapshot.content &&
    title.trim() === snapshot.title.trim() &&
    slug.trim() === snapshot.slug.trim() &&
    tagsEqual
  );
}

/** 两版标题清单是否完全一致（pos / level / text 逐项比），用于避免每次敲字都换一次 state。 */
function isSameOutline(left: OutlineItem[], right: OutlineItem[]) {
  return (
    left.length === right.length &&
    left.every((item, index) => item.pos === right[index].pos && item.level === right[index].level && item.text === right[index].text)
  );
}

interface ArticleEditorProps {
  articleId: string | null;
  /**
   * 编辑器自己在库里立起记录时上报（新建自动保存新建 / 全新文章直接发布）：这两处都会往 URL 补 `?id=`，
   * 那是**记录**不是**导航** —— 上层据此才敢不重挂载编辑器。
   */
  onArticleIdAdopted: (id: string) => void;
  /** AdminShell 顶栏里留好的空槽：操作条（返回/字数/状态/预览/设置/发布）用 portal 填进去，编辑器自己不再占一行 */
  topBarSlot: HTMLElement | null;
}

export default function ArticleEditor({
  articleId: initialArticleId,
  onArticleIdAdopted,
  topBarSlot,
}: ArticleEditorProps) {
  const [currentArticleId, setCurrentArticleId] = useState<string | null>(initialArticleId);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [availableTags, setAvailableTags] = useState<MultiSelectOption[]>([]);
  const [content, setContent] = useState(''); // 用于字数统计与变动监听
  const [published, setPublished] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [createdAt, setCreatedAt] = useState('');
  const [updatedAt, setUpdatedAt] = useState('');
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isSourceOpen, setIsSourceOpen] = useState(false);

  // 状态反馈
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveStatusText, setSaveStatusText] = useState<string>('');
  const [publishing, setPublishing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'publish' | 'restore' | 'unpublish' | null>(null);
  const [drawerTip, setDrawerTip] = useState<{ kind: 'ok' | 'err' | ''; msg: string }>({ kind: '', msg: '' });

  const handleRef = useRef<MilkdownHandle | null>(null);
  const [initialMd, setInitialMd] = useState('');
  const [loaded, setLoaded] = useState(!initialArticleId);
  // 源码栏文本：编辑器侧没改动时跟随 content，用户在里面敲字后与 content 分叉，提交才写回编辑器
  const [sourceText, setSourceText] = useState('');
  const [sourceCopied, setSourceCopied] = useState(false);
  // 源码栏占分栏宽度的比例；null = 用 CSS 默认的 clamp，拖动后才有值
  const [sourceRatio, setSourceRatio] = useState<number | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  // 目录：收放状态 + 当前标题清单 + 光标所在位置（用于点亮「当前章节」）
  const [isOutlineOpen, setIsOutlineOpen] = useState(false);
  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([]);
  const [outlineActivePos, setOutlineActivePos] = useState(0);
  // 目录栏头的高度：跟左侧工具栏逐像素对齐（工具栏高度受 flex 分配影响，量出来比写死常量稳）
  const [outlineHeadHeight, setOutlineHeadHeight] = useState<number | null>(null);
  // 写回编辑器失败时自增，用 key 重挂载编辑器并按 initialMd 重新灌入正文
  const [editorEpoch, setEditorEpoch] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sourcePaneRef = useRef<HTMLElement | null>(null);
  const sourceTextAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollSyncingRef = useRef(false);
  const splitDragRef = useRef<{ startX: number; startWidth: number; containerWidth: number } | null>(null);

  // 用于避免初始化加载时触发无意义的自动保存
  const isInitialMount = useRef(true);
  const isProgrammaticUpdateRef = useRef(false);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  // 持续输入时的最长攒批计时器：第一次输入时起表，之后不随输入重置
  const maxWaitTimerRef = useRef<NodeJS.Timeout | null>(null);
  // 有改动还没落库；失焦 / 页面隐藏 / 卸载据此决定要不要立刻保存
  const pendingChangeRef = useRef(false);
  const latestChangeRef = useRef<{ text: string; title: string; slug: string; tags: string[] } | null>(null);
  const isSavingRef = useRef(false);
  // 服务端确认过的发布状态：null = 还没载入（未知）。自动保存写不写 content 只能用它判，
  // 不能用 `published` state —— 那个初值 false 会把「未知」当成「未发布草稿」
  const publishedRef = useRef<boolean | null>(initialArticleId ? null : false);
  // 在途的自动保存：恢复线上 / 发布 / 下线要先等它落库，否则它会把刚清掉的草稿又写回来
  const savePromiseRef = useRef<Promise<{ id: string; slug: string } | null> | null>(null);
  // 记录线上正式版本快照，用于判断是否真正产生变动以及恢复回退
  const onlineSnapshotRef = useRef<OnlineSnapshot>({ title: '', slug: '', content: '', tags: [] });

  // 载入系统中已有的所有标签供下拉多选
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/tags');
        if (res.ok && !cancelled) {
          const data = (await res.json()) as Array<{ id: string; name: string; count: number }>;
          if (Array.isArray(data)) {
            setAvailableTags(
              data.map((item) => ({
                value: item.name,
                label: `#${item.name}`,
                description: `${item.count} 篇`,
              })),
            );
          }
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 载入已有文章（含未发布草稿 draftContent）
  useEffect(() => {
    if (!initialArticleId) {
      isInitialMount.current = false;
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/admin/articles/${initialArticleId}`);
        if (res.ok && !cancelled) {
          const data = (await res.json()) as {
            id: string;
            title: string;
            slug: string;
            content: string;
            draftContent: string | null;
            draftTitle: string | null;
            hasDraft: boolean;
            published: boolean;
            tags: string[];
            createdAt: string;
            updatedAt: string;
          };
          // 草稿标题优先：线上标题仍留在 title 列，发布时才提升
          setTitle(data.draftTitle ?? data.title);
          // 占位 slug 只在库里占位，界面一律当「还没填」，否则它会被当成真 slug 发布出去
          const displaySlug = isPlaceholderSlug(data.slug) ? '' : data.slug;
          setSlug(displaySlug);
          const initialText = data.draftContent ?? data.content;
          setContent(initialText);
          setInitialMd(initialText);
          setPublished(data.published);
          publishedRef.current = data.published;
          setHasDraft(data.hasDraft);
          const currentTags = Array.isArray(data.tags) ? data.tags : [];
          setSelectedTags(currentTags);
          setCreatedAt(data.createdAt);
          setUpdatedAt(data.updatedAt);
          setLoaded(true);

          // 记录线上正式版本快照
          onlineSnapshotRef.current = {
            title: data.title,
            slug: displaySlug,
            content: data.content,
            tags: currentTags,
          };

          if (data.hasDraft) {
            setSaveStatusText('已载入未发布的草稿版本');
          }
        }
      } catch {
        /* ignore */
      } finally {
        setTimeout(() => {
          isInitialMount.current = false;
        }, 500);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialArticleId]);

  const wordCount = useMemo(() => content.replace(/\s/g, '').length, [content]);
  const readMinutes = Math.max(1, Math.ceil(wordCount / 400));

  // 回到「与线上一致」时清掉库里已落下的草稿，否则刷新后编辑器又展示旧草稿
  const clearPersistedDraft = useCallback(() => {
    if (!currentArticleId) return;
    // 等在途保存先落库再清，避免清完又被它写回来
    void (savePromiseRef.current ?? Promise.resolve()).then(() =>
      fetch(`/api/admin/articles/${currentArticleId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearDraft: true }),
      }).catch(() => undefined),
    );
  }, [currentArticleId]);

  // 执行自动保存草稿
  const saveDraft = useCallback(
    async (
      text: string,
      currentTitle: string,
      currentSlug: string,
      tags: string[],
      keepalive = false,
    ): Promise<{ id: string; slug: string } | null> => {
      if (isSavingRef.current) return null;
      isSavingRef.current = true;
      setSaveStatus('saving');
      setSaveStatusText('正在保存草稿...');

      try {
        if (!currentArticleId) {
          // 新建模式：自动保存创建一条草稿记录
          const fallbackTitle = currentTitle.trim() || '无标题草稿';
          const fallbackSlug = currentSlug.trim() || makePlaceholderSlug();
          const res = await fetch('/api/admin/articles', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // 页面正在销毁时的保存要 keepalive，否则请求会被浏览器取消
            keepalive,
            body: JSON.stringify({
              title: fallbackTitle,
              slug: fallbackSlug,
              content: text,
              draftContent: text,
              published: false,
              tags,
            }),
          });
          const data = (await res.json()) as { ok?: boolean; article?: { id: string; slug: string; title: string } };
          if (res.ok && data.ok && data.article) {
            setCurrentArticleId(data.article.id);
            // 先认领、再补 URL —— 顺序不能反：上层据此把「我自己补的 URL」认出来并忽略
            onArticleIdAdopted(data.article.id);
            // 不回填数据库里的占位 slug：它只是库约束的占位，界面保持「还没填」
            // 静默更新 URL 参数为 ?menu=editor&id=xxx，确保新建文章草稿保存后刷新也不丢失
            if (typeof window !== 'undefined') {
              const newUrl = new URL(window.location.href);
              newUrl.searchParams.set('id', data.article.id);
              window.history.replaceState(null, '', newUrl.toString());
            }
            setSaveStatus('saved');
            const timeStr = new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            setSaveStatusText(`草稿已保存 ${timeStr}`);
            setHasDraft(true);
            return { id: data.article.id, slug: data.article.slug };
          } else {
            setSaveStatus('error');
            setSaveStatusText('自动保存失败');
            return null;
          }
        } else {
          // 已发布且与线上完全一致：不写草稿，也不能把状态报成「草稿已暂存」
          if (published && isSameAsOnlineSnapshot(text, currentTitle, currentSlug, tags, onlineSnapshotRef.current)) {
            setHasDraft(false);
            setSaveStatus('saved');
            setSaveStatusText('已发布（与线上一致）');
            clearPersistedDraft();
            return { id: currentArticleId, slug: currentSlug.trim() || slug.trim() };
          }

          // 已有文章编辑模式：静默更新草稿列（与线上相同的字段直接写 null，避免库里留下假草稿）
          const snapshot = onlineSnapshotRef.current;
          const trimmedTitle = currentTitle.trim();
          const contentDiffers = text !== snapshot.content;
          const titleDiffers = !!trimmedTitle && trimmedTitle !== snapshot.title.trim();
          const bodyPayload: Record<string, unknown> = {
            draftContent: contentDiffers ? text : null,
            tags,
          };
          if (trimmedTitle) {
            // 标题与正文同规则：已发布写 draftTitle，未发布直接写 title，状态未知时都不写
            if (publishedRef.current === true) bodyPayload.draftTitle = titleDiffers ? trimmedTitle : null;
            else if (publishedRef.current === false) bodyPayload.title = trimmedTitle;
          }
          if (currentSlug.trim()) bodyPayload.slug = currentSlug.trim();

          // 只有**服务端确认过是未发布草稿**才同步写正式 content：`published` state 的初值是 false，
          // 载入前 / 载入失败时它不代表线上状态，拿它当判据就会把草稿写进正式正文
          if (publishedRef.current === false) {
            bodyPayload.content = text;
          }

          const res = await fetch(`/api/admin/articles/${currentArticleId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            keepalive,
            body: JSON.stringify(bodyPayload),
          });
          const data = (await res.json()) as { ok?: boolean; article?: { slug?: string } };
          if (res.ok && data.ok) {
            setSaveStatus('saved');
            const timeStr = new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            // 已发布文章的草稿：只留「已暂存 + 时间」，线上旧版本的事实由旁边的金色「恢复线上」按钮承担
            setSaveStatusText(published ? `草稿已暂存 ${timeStr}` : `草稿已保存 ${timeStr}`);
            if (published) setHasDraft(contentDiffers || titleDiffers);
            // 占位 slug 不能回填到界面，但预览要用它拼 URL，所以只放进返回值
            return { id: currentArticleId, slug: data.article?.slug || currentSlug.trim() || slug.trim() };
          } else {
            setSaveStatus('error');
            setSaveStatusText('自动保存失败');
            return null;
          }
        }
      } catch {
        setSaveStatus('error');
        setSaveStatusText('网络异常，自动保存失败');
        return null;
      } finally {
        isSavingRef.current = false;
      }
    },
    [currentArticleId, published, slug, onArticleIdAdopted, clearPersistedDraft],
  );

  /** 等正在跑的自动保存落库：恢复 / 发布 / 下线要盖过它的结果，先等它结束再动手 */
  async function waitForPendingSave() {
    const pending = savePromiseRef.current;
    if (pending) await pending.catch(() => undefined);
  }

  // 丢掉排队中的自动保存：两个计时器都清，并标记没有待落库改动
  const discardPendingAutoSave = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (maxWaitTimerRef.current) {
      clearTimeout(maxWaitTimerRef.current);
      maxWaitTimerRef.current = null;
    }
    pendingChangeRef.current = false;
  }, []);

  // 把挂起的改动立刻落库：防抖到期、10 秒上限、失焦 / 页面隐藏 / 卸载都走这里
  const flushAutoSave = useCallback(
    (keepalive: boolean) => {
      const hasPending = pendingChangeRef.current;
      discardPendingAutoSave();
      const latest = latestChangeRef.current;
      if (!hasPending || !latest) return;
      const previous = savePromiseRef.current;
      // 页面正在销毁：等不了上一笔，直接发（saveDraft 撞上在途保存会丢弃，但总比不发强）
      if (keepalive) {
        savePromiseRef.current = saveDraft(latest.text, latest.title, latest.slug, latest.tags, true);
        return;
      }
      // 上一笔还在飞时 saveDraft 会直接丢弃这次改动，所以先等它落库再存
      savePromiseRef.current = (async () => {
        if (previous) await previous.catch(() => undefined);
        return saveDraft(latest.text, latest.title, latest.slug, latest.tags);
      })();
    },
    [discardPendingAutoSave, saveDraft],
  );

  // 防抖监听变动：停手 3 秒落库；持续输入时由 10 秒上限强制落一次
  const triggerAutoSave = useCallback(
    (newText: string, newTitle: string, newSlug: string, newTags: string[]) => {
      if (isInitialMount.current || isProgrammaticUpdateRef.current) return;

      // 如果是已发布文章，且内容与线上版本完全一致，则不触发保存草稿
      if (published) {
        if (isSameAsOnlineSnapshot(newText, newTitle, newSlug, newTags, onlineSnapshotRef.current)) {
          discardPendingAutoSave();
          setHasDraft(false);
          setSaveStatus('saved');
          setSaveStatusText('已发布（与线上一致）');
          clearPersistedDraft();
          return;
        }
      }

      latestChangeRef.current = { text: newText, title: newTitle, slug: newSlug, tags: newTags };
      pendingChangeRef.current = true;

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => flushAutoSave(false), SAVE_DEBOUNCE_MS);

      if (!maxWaitTimerRef.current) {
        maxWaitTimerRef.current = setTimeout(() => flushAutoSave(false), SAVE_MAX_WAIT_MS);
      }
    },
    [discardPendingAutoSave, flushAutoSave, published, clearPersistedDraft],
  );

  // 失焦 / 页面隐藏 / 关闭标签页：把挂起的改动立刻落库；页面可能正在销毁，用 keepalive 让请求活着走完
  useEffect(() => {
    const flushOnBlur = () => flushAutoSave(false);
    const flushOnHidden = () => flushAutoSave(true);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushOnHidden();
    };
    window.addEventListener('blur', flushOnBlur);
    window.addEventListener('pagehide', flushOnHidden);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('blur', flushOnBlur);
      window.removeEventListener('pagehide', flushOnHidden);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [flushAutoSave]);

  // ⌘/Ctrl+S：拦下浏览器「保存网页」，改为立刻落一次草稿并清掉排队计时器
  useEffect(() => {
    const handleSaveShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== 's') return;
      // 源码栏自己处理 ⌘S（把源码写回编辑器），这里不抢
      if (event.target === sourceTextAreaRef.current) return;
      event.preventDefault();
      if (pendingChangeRef.current) {
        flushAutoSave(false);
        return;
      }
      setSaveStatus('saved');
      setSaveStatusText('已是最新草稿');
    };
    document.addEventListener('keydown', handleSaveShortcut);
    return () => document.removeEventListener('keydown', handleSaveShortcut);
  }, [flushAutoSave]);

  // 站内路由跳走（组件卸载）同样兜一次：此时拿不到最新闭包，走 ref
  const flushAutoSaveRef = useRef(flushAutoSave);
  useEffect(() => {
    flushAutoSaveRef.current = flushAutoSave;
  });
  useEffect(() => () => flushAutoSaveRef.current(true), []);

  // 重新读一次正文标题：打开目录、正文变动、编辑器重建后各调一次
  const syncOutline = useCallback(() => {
    const next = handleRef.current?.getOutline() ?? [];
    setOutlineItems((prev) => (isSameOutline(prev, next) ? prev : next));
  }, []);

  const handleToggleOutline = () => {
    if (!isOutlineOpen) syncOutline();
    setIsOutlineOpen(!isOutlineOpen);
  };

  const handleOutlineJump = (item: OutlineItem) => {
    handleRef.current?.revealOutline(item.pos);
    setOutlineActivePos(item.pos);
  };

  // 层级压到 1~4：全用 H3 写的文章不该整体缩进两级
  const outlineEntries = useMemo(() => {
    const minLevel = outlineItems.length > 0 ? Math.min(...outlineItems.map((item) => item.level)) : 1;
    return outlineItems.map((item, index) => ({
      ...item,
      index,
      depth: Math.min(4, Math.max(1, item.level - minLevel + 1)),
    }));
  }, [outlineItems]);

  // 当前章节 = 位置最靠后、且不晚于「光标 / 视口顶部」的那条标题（-1 = 还没到第一个标题）
  const activeOutlineIndex = useMemo(() => {
    let active = -1;
    for (const entry of outlineEntries) {
      if (entry.pos <= outlineActivePos) active = entry.index;
    }
    return active;
  }, [outlineEntries, outlineActivePos]);

  // 量工具栏实际高度，交给目录栏头；工具栏随编辑器挂载 / 重挂载出现，依赖变了重新取节点
  useLayoutEffect(() => {
    const toolbar = containerRef.current?.querySelector('[data-editor-toolbar]');
    if (!(toolbar instanceof HTMLElement)) return;
    const measure = () => setOutlineHeadHeight(toolbar.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [loaded, editorEpoch]);

  // 正文变动处理
  const handleEditorInput = (md: string) => {
    // 折叠块开关这类只改节点属性、Markdown 不变的事务不触发自动保存
    if (md === content) return;
    // 源码栏没有未应用的改动时才跟随编辑器；有改动就以用户敲的那份为准，提交时整体覆盖
    const sourceWasClean = sourceText === content;
    setContent(md);
    syncOutline();
    if (isSourceOpen && sourceWasClean) setSourceText(md);
    if (isProgrammaticUpdateRef.current) return;
    triggerAutoSave(md, title, slug, selectedTags);
  };

  // 把源码栏文本写回编辑器：写回不生效时退回「按新正文重挂载」，保证右侧一定跟着变
  const applySourceDraft = () => {
    const nextText = sourceText;
    if (nextText === content) return;
    const handle = handleRef.current;
    let parsed = nextText;
    let applied = false;
    if (handle) {
      try {
        handle.replaceAll(nextText);
        // 回读确认写进去了：正文非空时回读必须也非空（实例失联时两次都读回空串）
        parsed = handle.getMarkdown();
        applied = parsed.trim() !== '' || nextText.trim() === '';
      } catch {
        applied = false;
      }
    }
    if (applied) {
      setContent(parsed);
      setSourceText(parsed);
    } else {
      // 编辑器写不进去（节点视图重建抛错 / 实例失联）：重挂载，用 initial 把新正文灌进去
      setInitialMd(nextText);
      setEditorReady(false);
      setEditorEpoch((prev) => prev + 1);
      setContent(nextText);
      setSourceText(nextText);
    }
    setSourceCopied(false);
    // 写回本身不会触发自动保存（markdownUpdated 回流与 content 相同会被去重），这里显式排一次
    triggerAutoSave(applied ? parsed : nextText, title, slug, selectedTags);
  };

  // 打开 / 关闭源码栏；打开时向编辑器取一次最新 Markdown，关闭时有未应用改动先应用
  const handleToggleSource = () => {
    if (isSourceOpen) {
      applySourceDraft();
      setIsSourceOpen(false);
      return;
    }
    const markdown = handleRef.current?.getMarkdown() ?? content;
    setContent(markdown);
    setSourceText(markdown);
    setSourceCopied(false);
    // 开源码栏已经把主区切成两栏，再挂一列目录会把正文挤到几百像素，这里直接收起目录
    setIsOutlineOpen(false);
    setIsSourceOpen(true);
  };

  // 复制源码全文；成功后 2 秒内按钮显示「已复制」
  const handleCopySource = async () => {
    const markdown = handleRef.current?.getMarkdown() ?? content;
    setContent(markdown);
    try {
      await navigator.clipboard.writeText(markdown);
      setSourceCopied(true);
      setTimeout(() => setSourceCopied(false), 2000);
    } catch {
      toast.error('复制失败，请在源码框内全选后手动复制');
    }
  };

  // 两栏按滚动比例同步：两边内容高度不同，无法按行对齐，只能让「滚到几分之几」对上
  useEffect(() => {
    if (!isSourceOpen) return;
    const source = sourceTextAreaRef.current;
    const preview = handleRef.current?.getScrollElement() ?? null;
    if (!source || !preview) return;

    const ratioOf = (element: HTMLElement) => {
      const range = element.scrollHeight - element.clientHeight;
      return range > 0 ? element.scrollTop / range : null;
    };
    const syncTo = (target: HTMLElement, ratio: number | null) => {
      if (ratio === null) return;
      const range = target.scrollHeight - target.clientHeight;
      if (range <= 0) return;
      scrollSyncingRef.current = true;
      target.scrollTop = ratio * range;
      requestAnimationFrame(() => {
        scrollSyncingRef.current = false;
      });
    };
    const handleSourceScroll = () => {
      if (scrollSyncingRef.current) return;
      syncTo(preview, ratioOf(source));
    };
    const handlePreviewScroll = () => {
      if (scrollSyncingRef.current) return;
      syncTo(source, ratioOf(preview));
    };

    source.addEventListener('scroll', handleSourceScroll, { passive: true });
    preview.addEventListener('scroll', handlePreviewScroll, { passive: true });
    return () => {
      source.removeEventListener('scroll', handleSourceScroll);
      preview.removeEventListener('scroll', handlePreviewScroll);
      scrollSyncingRef.current = false;
    };
  }, [isSourceOpen, editorReady]);

  // 拖动手柄按下：记下起点与当时的源码栏宽度，之后按位移换算成比例（比例随窗口自适应）
  const handleSplitPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const container = containerRef.current;
    const pane = sourcePaneRef.current;
    if (!container || !pane) return;
    event.preventDefault();
    splitDragRef.current = {
      startX: event.clientX,
      startWidth: pane.getBoundingClientRect().width,
      containerWidth: container.clientWidth,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  // 拖动中：源码栏限制在 280px 与「容器宽 - 360px」之间，保证右侧渲染视图仍有可用宽度
  const handleSplitPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = splitDragRef.current;
    if (!drag) return;
    const maxWidth = Math.max(280, drag.containerWidth - 360);
    const nextWidth = Math.min(maxWidth, Math.max(280, drag.startWidth + event.clientX - drag.startX));
    setSourceRatio(nextWidth / drag.containerWidth);
  };

  // 松开 / 取消：结束拖动并清掉临时的全局光标与禁选
  const handleSplitPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current) return;
    splitDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  // 键盘操作手柄：左右方向键按 24px 步进，与拖动共用同一套边界
  const handleSplitKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const container = containerRef.current;
    const pane = sourcePaneRef.current;
    if (!container || !pane) return;
    const step = event.key === 'ArrowLeft' ? -24 : 24;
    const maxWidth = Math.max(280, container.clientWidth - 360);
    const nextWidth = Math.min(maxWidth, Math.max(280, pane.getBoundingClientRect().width + step));
    setSourceRatio(nextWidth / container.clientWidth);
  };

  // 标题变动
  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setTitle(val);
    triggerAutoSave(content, val, slug, selectedTags);
  };

  // slug 变动
  const handleSlugChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setSlug(val);
    triggerAutoSave(content, title, val, selectedTags);
  };

  // 标签变动（多选下拉）
  const handleTagsChange = (tags: string[]) => {
    setSelectedTags(tags);
    triggerAutoSave(content, title, slug, tags);
  };

  // 正式发布 / 更新发布
  // 正式发布执行逻辑（通过二次确认后或新建首次发布触发）
  const doPublishArticle = async () => {
    const titleTrimmed = title.trim();
    const slugTrimmed = slug.trim();
    if (!titleTrimmed) {
      setIsDrawerOpen(true);
      setDrawerTip({ kind: 'err', msg: '请先填写文章标题' });
      return;
    }
    // slug 必填：库里那串 draft- 占位不算（它只满足唯一约束，不能当对外 URL）
    if (!slugTrimmed || isPlaceholderSlug(slugTrimmed)) {
      setIsDrawerOpen(true);
      setDrawerTip({ kind: 'err', msg: '请在设置中填写 URL 别名 slug（发布前必填，draft- 是系统占位）' });
      return;
    }
    // 编辑器不可用时 getMarkdown 返回空串，回落到最近一次同步的内容，避免把空正文存成草稿
    const md = handleRef.current?.getMarkdown() || content;
    if (!md.trim()) {
      setDrawerTip({ kind: 'err', msg: '正文内容不能为空' });
      return;
    }

    const tags = selectedTags;

    const wasPublished = published;
    setPublishing(true);
    setDrawerTip({ kind: '', msg: '' });
    // 在途的草稿保存先落库，否则它会在发布之后把 draftContent 又写回来
    await waitForPendingSave();

    try {
      if (currentArticleId) {
        // 更新已有文章为正式发布：将 draftContent 写入 content，并置空 draftContent
        const res = await fetch(`/api/admin/articles/${currentArticleId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: titleTrimmed,
            slug: slugTrimmed,
            content: md,
            clearDraft: true,
            published: true,
            tags,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; msg?: string };
        if (res.ok && data.ok) {
          setPublished(true);
          publishedRef.current = true;
          setHasDraft(false);
          // 发布内容就是新的线上版本，挂起的草稿保存已无意义
          discardPendingAutoSave();
          // 同步最新发布的线上快照
          onlineSnapshotRef.current = {
            title: titleTrimmed,
            slug: slugTrimmed,
            content: md,
            tags: selectedTags,
          };
          setSaveStatus('saved');
          setSaveStatusText(wasPublished ? '已成功发布并同步上线' : '文章已成功发布');
          setUpdatedAt(new Date().toLocaleString());
          setConfirmAction(null);
          // 发布成功即不需要再停在设置里（从抽屉触发的情形尤其明显）
          setIsDrawerOpen(false);
          toast.success(wasPublished ? '更新成功' : '发布成功');
        } else {
          setConfirmAction(null);
          setIsDrawerOpen(true);
          setDrawerTip({ kind: 'err', msg: data.msg || (wasPublished ? '更新失败' : '发布失败') });
          toast.error(data.msg || (wasPublished ? '更新失败' : '发布失败'));
        }
      } else {
        // 全新直接发布
        const res = await fetch('/api/admin/articles', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: titleTrimmed,
            slug: slugTrimmed,
            content: md,
            published: true,
            tags,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          msg?: string;
          article?: { id: string; slug: string; title: string };
        };
        if (res.ok && data.ok) {
          if (data.article?.id) {
            setCurrentArticleId(data.article.id);
            // 与自动保存新建同理：先认领、再补 URL
            onArticleIdAdopted(data.article.id);
            if (typeof window !== 'undefined') {
              const newUrl = new URL(window.location.href);
              newUrl.searchParams.set('id', data.article.id);
              window.history.replaceState(null, '', newUrl.toString());
            }
          }
          setPublished(true);
          publishedRef.current = true;
          setHasDraft(false);
          discardPendingAutoSave();
          onlineSnapshotRef.current = {
            title: titleTrimmed,
            slug: slugTrimmed,
            content: md,
            tags: selectedTags,
          };
          setSaveStatus('saved');
          setSaveStatusText('文章已成功发布');
          setCreatedAt(new Date().toLocaleString());
          setUpdatedAt(new Date().toLocaleString());
          setConfirmAction(null);
          setIsDrawerOpen(false);
          toast.success('发布成功');
        } else {
          setConfirmAction(null);
          setIsDrawerOpen(true);
          setDrawerTip({ kind: 'err', msg: data.msg || '发布失败' });
          toast.error(data.msg || '发布失败');
        }
      }
    } catch {
      setConfirmAction(null);
      setIsDrawerOpen(true);
      setDrawerTip({ kind: 'err', msg: '网络异常，请稍后重试' });
      toast.error('网络异常，请稍后重试');
    } finally {
      setPublishing(false);
    }
  };

  // 点击右上角发布按钮：若是已发布文章触发更新，则弹出二次确认弹窗；若是未发布文章则直接发布
  const handlePublishClick = () => {
    const titleTrimmed = title.trim();
    const slugTrimmed = slug.trim();
    if (!titleTrimmed) {
      setIsDrawerOpen(true);
      setDrawerTip({ kind: 'err', msg: '请先填写文章标题' });
      return;
    }
    // slug 必填：库里那串 draft- 占位不算（它只满足唯一约束，不能当对外 URL）
    if (!slugTrimmed || isPlaceholderSlug(slugTrimmed)) {
      setIsDrawerOpen(true);
      setDrawerTip({ kind: 'err', msg: '请在设置中填写 URL 别名 slug（发布前必填，draft- 是系统占位）' });
      return;
    }
    // 编辑器不可用时 getMarkdown 返回空串，回落到最近一次同步的内容，避免把空正文存成草稿
    const md = handleRef.current?.getMarkdown() || content;
    if (!md.trim()) {
      setDrawerTip({ kind: 'err', msg: '正文内容不能为空' });
      return;
    }

    if (published) {
      setConfirmAction('publish');
    } else {
      doPublishArticle();
    }
  };

  // 放弃草稿，恢复为线上已发布版本（在二次确认弹窗中确认后触发）
  const doRestoreOnlineVersion = async () => {
    if (!currentArticleId || !published) return;
    setRestoring(true);

    // 1. 立即清除正在排队的任何自动保存（防抖 + 10 秒上限都清掉，并作废待落库改动）
    discardPendingAutoSave();
    // 已经在途的那一次保存也要等它落库：否则它会在 clearDraft 之后把草稿写回来（「点了没恢复」）
    await waitForPendingSave();

    // 2. 标记程序化更新，阻止后续 DOM/Markdown 事件误触发自动保存
    isProgrammaticUpdateRef.current = true;

    try {
      const res = await fetch(`/api/admin/articles/${currentArticleId}`);
      if (res.ok) {
        const data = (await res.json()) as {
          content: string;
          title: string;
          slug: string;
          tags: string[];
        };
        const clearRes = await fetch(`/api/admin/articles/${currentArticleId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clearDraft: true }),
        });
        // 以前这里不检查响应：清草稿失败也照样走到「已恢复为线上版本」，界面在说谎
        if (!clearRes.ok) {
          setConfirmAction(null);
          setIsDrawerOpen(true);
          setDrawerTip({ kind: 'err', msg: '放弃草稿失败，请重试' });
          toast.error('放弃草稿失败，请重试');
          return;
        }

        const currentTags = Array.isArray(data.tags) ? data.tags : [];
        // 恢复所有状态为线上正式版本；占位 slug 仍按「还没填」展示
        const restoredSlug = isPlaceholderSlug(data.slug) ? '' : data.slug;
        setTitle(data.title);
        setSlug(restoredSlug);
        setSelectedTags(currentTags);
        setContent(data.content);
        setInitialMd(data.content);

        // 同步更新线上快照
        onlineSnapshotRef.current = {
          title: data.title,
          slug: restoredSlug,
          content: data.content,
          tags: currentTags,
        };

        // 将编辑器内容重置回线上正文
        handleRef.current?.replaceAll(data.content);

        setHasDraft(false);
        setSaveStatus('saved');
        setSaveStatusText('已恢复为线上版本');
        setConfirmAction(null);
        toast.info('已恢复为线上版本');
      } else {
        setIsDrawerOpen(true);
        setDrawerTip({ kind: 'err', msg: '恢复线上版本失败，请重试' });
        setConfirmAction(null);
        toast.error('恢复线上版本失败，请重试');
      }
    } catch {
      setIsDrawerOpen(true);
      setDrawerTip({ kind: 'err', msg: '网络异常，请稍后重试' });
      setConfirmAction(null);
      toast.error('网络异常，请稍后重试');
    } finally {
      setRestoring(false);
      // 延迟重置程序化标记，确保 replaceAll 触发的微任务/异步事件全部消化完毕
      setTimeout(() => {
        isProgrammaticUpdateRef.current = false;
      }, 500);
    }
  };

  /** 已发布文章下线：读者侧只剩管理员可见，正文与未发布草稿都保留（二次确认后触发） */
  const doUnpublishArticle = async () => {
    if (!currentArticleId || !published) return;
    setUnpublishing(true);
    // 清掉排队中的自动保存：它带着「已发布」的旧状态，下线后再跑会写出误导性状态
    discardPendingAutoSave();
    await waitForPendingSave();
    try {
      const res = await fetch(`/api/admin/articles/${currentArticleId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ published: false }),
      });
      const data = (await res.json()) as { ok?: boolean; msg?: string };
      if (res.ok && data.ok) {
        setPublished(false);
        publishedRef.current = false;
        setSaveStatus('saved');
        setSaveStatusText('已下线');
        setConfirmAction(null);
        toast.success('已下线，普通读者不再能访问');
      } else {
        setConfirmAction(null);
        toast.error(data.msg || '下线失败，请重试');
      }
    } catch {
      setConfirmAction(null);
      toast.error('网络异常，请稍后重试');
    } finally {
      setUnpublishing(false);
    }
  };

  // 预览：已发布且与线上一致 → 直接开正式文章页；其余情形先落一次草稿、再开带 preview 参数的页面
  const handlePreview = async () => {
    // 编辑器不可用时 getMarkdown 返回空串，回落到最近一次同步的内容，避免把空正文存成草稿
    const md = handleRef.current?.getMarkdown() || content;
    // 有挂起的自动保存先作废（下面会显式存一次最新的）
    discardPendingAutoSave();
    const slugTrimmed = slug.trim();

    if (published && isSameAsOnlineSnapshot(md, title, slugTrimmed, selectedTags, onlineSnapshotRef.current)) {
      if (!slugTrimmed) {
        setIsDrawerOpen(true);
        setDrawerTip({ kind: 'err', msg: '这篇文章还没有对外 slug（库里是 draft- 占位），请先在设置中填写' });
        return;
      }
      // 线上就是当前内容：预览 = 正式文章页，不带 preview 参数、也不落草稿
      window.open(`/articles/${encodeURIComponent(slugTrimmed)}`, '_blank');
      return;
    }

    // 先等挂起的自动保存落库，避免它占着 isSavingRef 让这次保存直接返回 null
    await waitForPendingSave();
    const saved = await (savePromiseRef.current = saveDraft(md, title, slug, selectedTags));
    const targetArticleId = saved?.id ?? currentArticleId;
    // 不现造占位 slug：URL 里的 slug 必须在库里真实存在，否则预览页 404
    const targetSlug = saved?.slug || slugTrimmed;
    if (!targetSlug) {
      setIsDrawerOpen(true);
      setDrawerTip({ kind: 'err', msg: '这篇草稿还没有可用的 slug，预览无法定位文章，请先在设置中填写' });
      return;
    }

    // 在新标签页打开预览页（带 preview=1 以及 articleId）
    const previewUrl = targetArticleId
      ? `/articles/${encodeURIComponent(targetSlug)}?preview=1&articleId=${encodeURIComponent(targetArticleId)}`
      : `/articles/${encodeURIComponent(targetSlug)}?preview=1`;
    window.open(previewUrl, '_blank');
  };

  // 操作条挂进 AdminShell 顶栏的空槽（portal）：状态与处理器都在这层，父级只提供 DOM 落点
  const actionBar = (
    <div className={styles.actionBar}>
      <div className={styles.statsText}>共 {wordCount} 字 · 约 {readMinutes} 分钟阅读</div>

      <div className={styles.topCenter}>
        <span
          className={cn(
            styles.statusIndicator,
            saveStatus === 'saving' && styles.statusSaving,
            saveStatus === 'saved' && styles.statusSaved,
            saveStatus === 'error' && styles.statusError,
          )}
        />
        <span className={styles.statusText} title={saveStatusText || (published ? '已发布' : '草稿')}>
          {saveStatusText || (published ? '已发布' : '草稿')}
        </span>
      </div>

      <div className={styles.topRight}>
        {published && hasDraft && (
          <button
            type="button"
            className={styles.draftPromptButton}
            onClick={() => setConfirmAction('restore')}
            title="检测到未发布的草稿修改（线上读者仍看到旧版本）。点击可放弃草稿并恢复线上内容"
          >
            <span className={styles.draftDot} aria-hidden />
            <RotateCcw size={13} />
            <span>恢复线上</span>
          </button>
        )}

        <button
          type="button"
          className={styles.iconButton}
          onClick={handlePreview}
          title="新窗口预览实际效果"
          aria-label="预览"
        >
          <Eye size={14} />
          <span className={styles.labelTextOptional}>预览</span>
        </button>

        <button
          type="button"
          className={cn(styles.iconButton, isSourceOpen && styles.iconButtonActive)}
          onClick={handleToggleSource}
          title="打开源码附表：可直接编辑 Markdown 源码"
          aria-label="源码"
          aria-pressed={isSourceOpen}
        >
          <FileCode size={14} />
          <span className={styles.labelTextOptional}>源码</span>
        </button>

        <button
          type="button"
          className={cn(styles.iconButton, isDrawerOpen && styles.iconButtonActive)}
          onClick={() => setIsDrawerOpen(!isDrawerOpen)}
          title="文章设置"
          aria-label="设置"
        >
          <Settings size={14} />
          <span className={styles.labelTextOptional}>设置</span>
        </button>

        {published && (
          <button
            type="button"
            className={cn(styles.iconButton, styles.offlineButton)}
            onClick={() => setConfirmAction('unpublish')}
            title="下线这篇文章：普通读者将无法访问，正文与草稿都会保留"
            aria-label="下线"
            disabled={unpublishing}
          >
            <CloudOff size={14} />
            <span className={styles.labelText}>下线</span>
          </button>
        )}

        <button type="button" className={styles.publishButton} onClick={handlePublishClick} disabled={publishing}>
          {publishing ? (
            <>
              <Spinner size={13} />
              <span>发布中...</span>
            </>
          ) : (
            <>
              <Check size={14} />
              <span>{published ? '更新发布' : '发布文章'}</span>
            </>
          )}
        </button>
      </div>
    </div>
  );

  // 二次确认弹窗的三态文案与动作；confirmAction 为 null 时弹窗不渲染，取哪一支都无所谓
  const confirmDialog =
    confirmAction === 'publish'
      ? { title: '确认更新发布', confirmText: '确认更新', variant: 'primary' as const, loading: publishing, onConfirm: doPublishArticle }
      : confirmAction === 'restore'
        ? { title: '确认放弃草稿', confirmText: '放弃并恢复', variant: 'danger' as const, loading: restoring, onConfirm: doRestoreOnlineVersion }
        : { title: '确认下线', confirmText: '下线', variant: 'danger' as const, loading: unpublishing, onConfirm: doUnpublishArticle };

  return (
    <div ref={containerRef} className={cn(styles.container, isSourceOpen && styles.containerSplit)}>
      {topBarSlot && createPortal(actionBar, topBarSlot)}

      {/* 源码左栏：所见即所得编辑器里全选复制拿到的是渲染后的文章，源码只能从这里选 / 一键复制；右侧保留渲染视图 */}
      {isSourceOpen && (
        <section
          ref={sourcePaneRef}
          className={styles.sourcePanel}
          style={sourceRatio === null ? undefined : { flexBasis: `${sourceRatio * 100}%` }}
          aria-label="Markdown 源码"
        >
          <div className={styles.sourceHead}>
            <span className={styles.sourceTitle}>Markdown 源码</span>
            <span className={styles.sourceMeta}>
              共 {sourceText.length} 字符
              {sourceText !== content && <em className={styles.sourceDirtyHint}>未应用</em>}
            </span>
            <div className={styles.sourceActions}>
              <button
                type="button"
                className={cn(styles.sourceApplyButton, sourceText !== content && styles.sourceApplyDirty)}
                onClick={applySourceDraft}
                disabled={sourceText === content}
                title="把源码改动写回正文（⌘/Ctrl + S）"
              >
                应用更改
              </button>
              <button
                type="button"
                className={cn(styles.sourceCopyButton, sourceCopied && styles.sourceCopied)}
                onClick={handleCopySource}
                title="复制全文到剪贴板"
              >
                {sourceCopied ? <Check size={13} /> : <Copy size={13} />}
                <span>{sourceCopied ? '已复制' : '复制全文'}</span>
              </button>
              <button
                type="button"
                className={styles.sourceClose}
                onClick={handleToggleSource}
                title="关闭源码（Esc）：有未应用改动会先应用"
                aria-label="关闭源码"
              >
                ✕
              </button>
            </div>
          </div>
          <textarea
            ref={sourceTextAreaRef}
            className={styles.sourceText}
            value={sourceText}
            spellCheck={false}
            placeholder="（正文还是空的）"
            onChange={(event) => setSourceText(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                applySourceDraft();
                return;
              }
              if (event.key === 'Escape') handleToggleSource();
            }}
          />
        </section>
      )}

      {/* 分栏拖动手柄：左右拖动重新划分源码栏与渲染视图 */}
      {isSourceOpen && (
        <div
          className={styles.splitHandle}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整源码与渲染视图的宽度"
          aria-valuenow={sourceRatio === null ? undefined : Math.round(sourceRatio * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          tabIndex={0}
          onPointerDown={handleSplitPointerDown}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={handleSplitPointerEnd}
          onPointerCancel={handleSplitPointerEnd}
          onKeyDown={handleSplitKeyDown}
        />
      )}

      {/* 沉浸式主编辑区：左列（工具栏 → 标题 → 正文），右列是收放式目录 */}
      <div className={styles.mainArea}>
        <div className={styles.editorWrapper}>
          {loaded && (
            <MilkdownWrapper
              key={editorEpoch}
              initial={initialMd}
              headerSlot={
                <div className={styles.titleWrapper}>
                  <input
                    className={styles.titleInput}
                    type="text"
                    value={title}
                    onChange={handleTitleChange}
                    placeholder="输入文章标题..."
                  />
                </div>
              }
              onReady={(h) => {
                handleRef.current = h;
                setEditorReady(true);
                syncOutline();
              }}
              onInput={handleEditorInput}
              onOutlineCursor={isOutlineOpen ? setOutlineActivePos : undefined}
              onOutlineScroll={isOutlineOpen ? setOutlineActivePos : undefined}
              outlineToggle={{ open: isOutlineOpen, onToggle: handleToggleOutline }}
            />
          )}
        </div>

        <aside
          id="editor-outline"
          className={cn(styles.outlineRail, isOutlineOpen && styles.outlineRailOpen)}
          aria-hidden={!isOutlineOpen}
        >
          {/* 收起时不渲染列表：否则里面的按钮在 aria-hidden 容器里仍能被 Tab 聚焦 */}
          {isOutlineOpen && (
            <>
              <div className={styles.outlineHead} style={outlineHeadHeight === null ? undefined : { height: outlineHeadHeight }}>
                目录
              </div>
              {outlineItems.length === 0 ? (
                <p className={styles.outlineEmpty}>正文里还没有标题</p>
              ) : (
                <div className={styles.outlineList}>
                  {outlineEntries.map((entry) => (
                    <button
                      key={`${entry.pos}-${entry.index}`}
                      type="button"
                      className={cn(
                        styles.outlineItem,
                        entry.depth === 2 && styles.outlineDepth2,
                        entry.depth === 3 && styles.outlineDepth3,
                        entry.depth === 4 && styles.outlineDepth4,
                        entry.index === activeOutlineIndex && styles.outlineItemActive,
                      )}
                      onClick={() => handleOutlineJump(entry)}
                      title={entry.text || '未命名标题'}
                    >
                      {entry.text || '未命名标题'}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </aside>
      </div>

      {/* 右侧滑出设置抽屉遮罩 */}
      {isDrawerOpen && <div className={styles.drawerOverlay} onClick={() => setIsDrawerOpen(false)} />}

      {/* 右侧滑出设置抽屉 */}
      {isDrawerOpen && (
        <div className={styles.drawer}>
          <div className={styles.drawerHead}>
            <span className={styles.drawerTitle}>文章设置</span>
            <button type="button" className={styles.closeButton} onClick={() => setIsDrawerOpen(false)}>
              ✕
            </button>
          </div>

          <div className={styles.drawerBody}>
            <div className={styles.field}>
              <label className={styles.label}>
                <Globe size={12} style={{ display: 'inline', marginRight: 4 }} />
                URL 别名 (Slug)
              </label>
              <input
                className={styles.input}
                type="text"
                value={slug}
                onChange={handleSlugChange}
                placeholder="english-lowercase-with-dashes"
              />
              <div className={styles.fieldHint}>发布前必填；draft- 开头是系统占位，不能用作对外 slug。</div>
            </div>

            <div className={styles.field}>
              <label className={styles.label}>
                <Tag size={12} style={{ display: 'inline', marginRight: 4 }} />
                文章标签
              </label>
              <MultiSelect
                options={availableTags}
                value={selectedTags}
                onChange={handleTagsChange}
                placeholder="选择或输入新标签..."
                allowCreate
              />
            </div>

            <div className={styles.metaSection}>
              <div className={styles.metaRow}>
                <span className={styles.metaKey}>发布状态</span>
                <span className={cn(styles.metaValue, published && styles.metaGold)}>
                  {published ? '已发布' : '草稿'}
                </span>
              </div>
              <div className={styles.metaRow}>
                <span className={styles.metaKey}>创建时间</span>
                <span className={styles.metaValue}>{createdAt || '刚刚'}</span>
              </div>
              <div className={styles.metaRow}>
                <span className={styles.metaKey}>上次更新</span>
                <span className={styles.metaValue}>{updatedAt || '刚刚'}</span>
              </div>
              <div className={styles.metaRow}>
                <span className={styles.metaKey}>字数统计</span>
                <span className={styles.metaValue}>{wordCount} 字</span>
              </div>
            </div>

            {drawerTip.msg && (
              <div
                className={cn(
                  styles.tip,
                  drawerTip.kind === 'ok' && styles.tipOk,
                  drawerTip.kind === 'err' && styles.tipErr,
                )}
              >
                {drawerTip.msg}
              </div>
            )}

            <div className={styles.hint}>
              <HelpCircle size={12} style={{ display: 'inline', marginRight: 4 }} />
              编辑内容时会自动防抖暂存为草稿；点下方【{published ? '更新发布' : '发布文章'}
              】或右上角同名按钮，才会将最新内容正式同步至线上供访客阅读。
            </div>
          </div>

          {/* 抽屉底部发布入口：被拦到设置里补 slug 后，不必再回顶栏点一次 */}
          <div className={styles.drawerFooter}>
            <button
              type="button"
              className={cn(styles.publishButton, styles.drawerPublishButton)}
              onClick={handlePublishClick}
              disabled={publishing}
            >
              {publishing ? (
                <>
                  <Spinner size={13} />
                  <span>发布中...</span>
                </>
              ) : (
                <>
                  <Check size={14} />
                  <span>{published ? '更新发布' : '发布文章'}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* 放弃草稿 / 更新发布 统一二次确认弹窗 */}
      <Modal
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        title={confirmDialog.title}
        confirmText={confirmDialog.confirmText}
        confirmVariant={confirmDialog.variant}
        loading={confirmDialog.loading}
        onConfirm={confirmDialog.onConfirm}
      >
        {confirmAction === 'publish' ? (
          <>
            <Modal.Description>
              确定要将当前的草稿修改<Modal.Highlight>更新发布到线上</Modal.Highlight>吗？
            </Modal.Description>
            <Modal.Hint>更新后线上读者将立即看到最新内容，未发布的暂存草稿将被合并清除。</Modal.Hint>
          </>
        ) : confirmAction === 'restore' ? (
          <>
            <Modal.Description>
              确定要<Modal.Highlight>放弃未发布的草稿修改</Modal.Highlight>，恢复为线上已发布版本吗？
            </Modal.Description>
            <Modal.Hint>此操作将丢弃当前本地未发布的所有编辑修改，且不可撤销。</Modal.Hint>
          </>
        ) : (
          <>
            <Modal.Description>
              确定要让这篇文章<Modal.Highlight>下线</Modal.Highlight>吗？
            </Modal.Description>
            <Modal.Hint>下线后普通读者访问会看到无权限提示（管理员仍可预览）；正文与未发布的草稿都会保留，随时可以重新发布。</Modal.Hint>
          </>
        )}
      </Modal>
    </div>
  );
}
