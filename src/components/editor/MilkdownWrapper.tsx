'use client';
// Milkdown V7 所见即所得 Markdown 编辑器封装
// 对外暴露 handle { getMarkdown, replaceAll }；onInput 用于字数统计等实时同步。
// 工具栏按钮定义、激活态计算、code_block 键盘交互等逻辑已抽取到 tools/ 目录。
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Editor, rootCtx, editorViewCtx } from '@milkdown/kit/core';
import { nord } from '@milkdown/theme-nord';
import { useEditor, useInstance, Milkdown, MilkdownProvider } from '@milkdown/react';
import {
  commonmark,
  toggleLinkCommand,
  insertImageCommand,
  wrapInHeadingCommand,
  wrapInBlockquoteCommand,
  createCodeBlockCommand,
  turnIntoTextCommand,
} from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import { history } from '@milkdown/kit/plugin/history';
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener';
import { getMarkdown, replaceAll, callCommand, insert, $prose } from '@milkdown/kit/utils';
import { undoDepth, redoDepth } from '@milkdown/kit/prose/history';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { codeBlockComponent } from '@milkdown/kit/component/code-block';
import { ListTree } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import { configureSharedCodeBlock, configureSharedDetails, configureSharedImage } from './milkdownShared';
import {
  detailsContentSchema,
  detailsInputRule,
  detailsKeymap,
  detailsSchema,
  detailsSummarySchema,
  detailsView,
  insertDetailsCommand,
} from './details';
import {
  computeActiveKeys,
  getHeadingLevel,
  getActiveLinkHref,
  createToolbarTools,
  headingLevels,
  groupAfter,
  TABLE_TEMPLATE,
  registerBlockquoteKeyHandler,
  registerCodeBlockKeyHandler,
  registerLanguagePickerKeyHandler,
  markToggleKeymap,
  extractCodeBlockTitles,
  injectCodeBlockTitles,
  registerCodeBlockTitleObserver,
  getDomCodeBlockTitles,
  createMarkdownPastePlugin,
  createTableControlsPlugin,
} from './tools';
import '@milkdown/theme-nord/style.css';
import contentStyles from './MilkdownContent.module.css';
import styles from './MilkdownWrapper.module.css';

// 目录高亮判定的视口偏移：标题要越过滚动容器顶部这么多才算「当前章节」
const OUTLINE_ANCHOR_OFFSET = 24;

// 弹出层贴住触发按钮定位（坐标相对 .wrap），右侧放不下时向左夹取；顶部不高于工具条底边
const HEADING_MENU_WIDTH = 180;
const POPOVER_MENU_WIDTH = 280;

function resolveMenuPosition(wrapElement: HTMLElement, anchor: HTMLElement, menuWidth: number, menuFloor: number) {
  const anchorRect = anchor.getBoundingClientRect();
  const wrapRect = wrapElement.getBoundingClientRect();
  const maxLeft = Math.max(0, wrapRect.width - menuWidth - 8);
  return {
    left: Math.min(Math.max(0, anchorRect.left - wrapRect.left), maxLeft),
    top: Math.max(anchorRect.bottom - wrapRect.top, menuFloor) + 6,
  };
}

export interface MilkdownHandle {
  getMarkdown: () => string;
  replaceAll: (md: string) => void;
  /** 正文滚动容器：与外层源码栏做同步滚动时用 */
  getScrollElement: () => HTMLElement | null;
  /** 当前正文的标题清单：pos 是标题节点在 ProseMirror 文档里的位置，编辑重建 DOM 后依然有效 */
  getOutline: () => OutlineItem[];
  /** 跳到某个标题：滚动到它并把光标放进去 */
  revealOutline: (pos: number) => void;
}

/** 目录条目：level 取 1~6 的标题层级，text 已去掉多余空白 */
export interface OutlineItem {
  pos: number;
  level: number;
  text: string;
}

interface Props {
  initial?: string;
  /** 工具栏与正文之间的槽位（写文章页把标题输入框放这里：工具栏在上、标题在下，对齐语雀） */
  headerSlot?: ReactNode;
  onReady?: (handle: MilkdownHandle) => void;
  onInput?: (md: string) => void;
  /** 光标位置变化：给目录算「当前章节」，只有展开目录时上层才传 */
  onOutlineCursor?: (pos: number) => void;
  /** 视口滚动后「顶部所在章节」的标题位置；-1 = 视口在第一个标题之前 */
  onOutlineScroll?: (pos: number) => void;
  /** 工具栏右端的目录开关：状态与回调由外层给，按钮本身与其它工具按钮同族 */
  outlineToggle?: { open: boolean; onToggle: () => void };
}

// 与详情页目录同一口径：只取 H1~H4，折叠块里的标题不进目录（默认收起，点进去看不到内容）
function readOutline(view: EditorView): OutlineItem[] {
  const items: OutlineItem[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === 'details') return false;
    if (node.type.name !== 'heading') return;
    const level = node.attrs.level as number;
    if (level > 4) return false;
    items.push({ pos, level, text: node.textContent.replace(/\s+/g, ' ').trim() });
    return false;
  });
  return items;
}

/** 视口顶部往下 24px 落在哪个标题之后：返回该标题的文档位置，没有则 -1 */
function findOutlineAnchor(view: EditorView, scroller: HTMLElement): number {
  const containerTop = scroller.getBoundingClientRect().top;
  let anchor = -1;
  for (const item of readOutline(view)) {
    const dom = view.nodeDOM(item.pos);
    if (!(dom instanceof HTMLElement)) continue;
    if (dom.getBoundingClientRect().top - containerTop > OUTLINE_ANCHOR_OFFSET) break;
    anchor = item.pos;
  }
  return anchor;
}

function MilkdownEditor({ initial, headerSlot, onReady, onInput, onOutlineCursor, onOutlineScroll, outlineToggle }: Props) {
  const readyRef = useRef(false);
  const titlesStateRef = useRef<string[]>([]);
  const titleObserverRef = useRef<{
    disconnect: () => void;
    resetInitialTitles: (newTitles: string[]) => void;
  } | null>(null);
  const onReadyRef = useRef(onReady);
  const onInputRef = useRef(onInput);
  const onOutlineCursorRef = useRef(onOutlineCursor);
  const onOutlineScrollRef = useRef(onOutlineScroll);
  const editorScrollRef = useRef<HTMLDivElement | null>(null);

  // 初始化时提取标题并清洗 Markdown，确保进入 Milkdown 的只有纯净语言名
  const [initialData] = useState(() => {
    if (!initial) return { cleanMarkdown: '', titles: [] };
    return extractCodeBlockTitles(initial);
  });

  useEffect(() => {
    titlesStateRef.current = [...initialData.titles];
  }, [initialData]);

  const [activeKeys, setActiveKeys] = useState<ReadonlySet<string>>(new Set());
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [headingDropdownOpen, setHeadingDropdownOpen] = useState(false);
  // 标题下拉贴住 H 按钮：位置在打开时按按钮矩形算，坐标相对 .wrap
  const [headingMenuPos, setHeadingMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [currentHeadingLevel, setCurrentHeadingLevel] = useState(0);
  const [linkPopover, setLinkPopover] = useState<{ open: boolean; href: string }>({ open: false, href: '' });
  const [linkMenuPos, setLinkMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [imagePopover, setImagePopover] = useState<{ open: boolean; src: string }>({ open: false, src: '' });
  const [imageMenuPos, setImageMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [tooltip, setTooltip] = useState<{ text: string; left: number; top: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const toolButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const headingDropdownRef = useRef<HTMLDivElement>(null);
  const linkPopoverRef = useRef<HTMLDivElement>(null);
  const imagePopoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 不要在渲染期写 ref（React 19 禁止），统一在 effect 里同步最新回调
    onReadyRef.current = onReady;
    onInputRef.current = onInput;
    onOutlineCursorRef.current = onOutlineCursor;
    onOutlineScrollRef.current = onOutlineScroll;
  });

  // useEditor 负责创建编辑器（返回的 get 每次渲染都是新函数，不能进 effect 依赖）；
  // 取实例用 useInstance——它的 getEditor 是 useCallback 包裹的稳定引用
  useEditor((root) =>
    Editor.make()
      .config(nord) // 官方写法：nord 类型是 (ctx)=>void，正是 config 期望的 Config = (ctx) => void
      .config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
          // 对外暴露时自动注入当前最新的代码块标题（从活的 DOM 中按物理顺序提取）
          const view = _ctx.get(editorViewCtx);
          const currentTitles = view ? getDomCodeBlockTitles(view.dom) : titlesStateRef.current;
          const enrichedMarkdown = injectCodeBlockTitles(markdown, currentTitles);
          onInputRef.current?.(enrichedMarkdown);
        });
        // 统一注入 CodeMirror 官方代码块配置与复制反馈
        configureSharedCodeBlock(ctx);
        configureSharedImage(ctx);
        configureSharedDetails(ctx);
      })
      .use(commonmark)
      .use(gfm)
      .use(detailsSummarySchema)
      .use(detailsContentSchema)
      .use(detailsSchema)
      .use(detailsView)
      .use(detailsInputRule)
      .use(insertDetailsCommand)
      .use(detailsKeymap)
      .use($prose((ctx) => createMarkdownPastePlugin(ctx)))
      .use($prose(() => createTableControlsPlugin()))
      .use(markToggleKeymap)
      .use(history)
      .use(listener)
      .use(codeBlockComponent),
  );
  const [loading, getEditor] = useInstance();

  useEffect(() => {
    if (loading || readyRef.current) return;
    const editor = getEditor();
    if (!editor) return;
    readyRef.current = true;
    if (initialData.cleanMarkdown) {
      editor.action(replaceAll(initialData.cleanMarkdown));
    }
    // 句柄每次调用都重新取当前实例：dev 下 StrictMode 会销毁重建编辑器，闭包里捕获的实例可能已经没有 editorView
    onReadyRef.current?.({
      getMarkdown: () => {
        const current = getEditor();
        if (!current) return '';
        const rawMarkdown = current.action(getMarkdown()) ?? '';
        const view = current.action((ctx) => ctx.get(editorViewCtx)) as EditorView | undefined;
        const currentTitles = view ? getDomCodeBlockTitles(view.dom) : titlesStateRef.current;
        return injectCodeBlockTitles(rawMarkdown, currentTitles);
      },
      replaceAll: (md) => {
        const current = getEditor();
        if (!current) return;
        const { cleanMarkdown, titles } = extractCodeBlockTitles(md);
        titlesStateRef.current = [...titles];
        titleObserverRef.current?.resetInitialTitles(titles);
        current.action(replaceAll(cleanMarkdown));
      },
      getScrollElement: () => editorScrollRef.current,
      getOutline: () => {
        const view = getEditor()?.action((ctx) => ctx.get(editorViewCtx)) as EditorView | undefined;
        return view ? readOutline(view) : [];
      },
      revealOutline: (pos) => {
        const view = getEditor()?.action((ctx) => ctx.get(editorViewCtx)) as EditorView | undefined;
        if (!view) return;
        const headingDom = view.nodeDOM(pos);
        if (!(headingDom instanceof HTMLElement)) return;
        headingDom.scrollIntoView({ block: 'start', behavior: 'smooth' });
        // 把光标放进标题正文开头：目录高亮跟着走，接着打字也不会丢上下文
        const cursorPos = Math.min(pos + 1, view.state.doc.content.size);
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(cursorPos))));
        view.focus();
      },
    });
  }, [loading, getEditor, initialData]);

  // 获取 EditorView 实例
  function getView(): EditorView | undefined {
    const editor = getEditor();
    if (!editor) return undefined;
    return editor.action((ctx) => ctx.get(editorViewCtx)) as EditorView | undefined;
  }

  // 工具条命令执行后立即刷新激活态
  function syncActive() {
    const view = getView();
    if (!view) return;
    const { state } = view;
    setActiveKeys(computeActiveKeys(view));
    setCanUndo(undoDepth(state) > 0);
    setCanRedo(redoDepth(state) > 0);
    setCurrentHeadingLevel(getHeadingLevel(view));
    const href = getActiveLinkHref(view);
    if (href !== null) setLinkPopover((prev) => ({ ...prev, href }));
  }

  // 选区同步：工具栏激活态 + 目录的「当前章节」。只在事件回调里跑，渲染期不碰 ref
  function syncSelection() {
    syncActive();
    const view = getView();
    if (view) onOutlineCursorRef.current?.(view.state.selection.from);
  }

  // 执行工具栏命令：callCommand → command.run → editor.action 三级回退
  function runCommand(command: unknown, payload?: unknown) {
    const editor = getEditor();
    if (!editor) return;
    try {
      const cmd = command as { key?: unknown; run?: (payload?: unknown) => unknown };
      // $command 本身是带 .key 的函数：必须先按 key 走 callCommand，否则被当成裸 Command 静默不执行
      if (cmd.key) {
        editor.action(callCommand(cmd.key as never, payload));
      } else if (typeof command === 'function') {
        // 裸 ProseMirror Command：直接对当前 view 执行（收尾统一走 syncActive）
        const view = getView();
        if (!view) return;
        (command as unknown as (state: EditorView['state'], dispatch: EditorView['dispatch'], view: EditorView) => boolean)(
          view.state,
          view.dispatch,
          view,
        );
      } else if (typeof cmd.run === 'function') {
        cmd.run(payload);
      } else {
        (editor.action as (command: unknown, payload?: unknown) => unknown)(command, payload);
      }
    } catch {
      try {
        (editor.action as (command: unknown, payload?: unknown) => unknown)(command, payload);
      } catch {
        // ignore
      }
    }
    syncActive();
  }

  function insertTable() {
    const editor = getEditor();
    if (!editor) return;
    editor.action(insert(TABLE_TEMPLATE, false));
    syncActive();
  }

  // 引用 toggle：光标已在 blockquote 内则 unwrap（避免嵌套），否则 wrap
  function toggleBlockquote() {
    const view = getView();
    if (!view) return;
    const { state } = view;
    const { selection } = state;

    // 向上遍历祖先节点，找最近的 blockquote
    let blockquoteDepth = -1;
    for (let depth = selection.$from.depth; depth >= 0; depth--) {
      if (selection.$from.node(depth)?.type.name === 'blockquote') {
        blockquoteDepth = depth;
        break;
      }
    }

    if (blockquoteDepth >= 0) {
      // unwrap：用 blockquote 的子节点内容替换 blockquote 本身
      const node = selection.$from.node(blockquoteDepth);
      const start = selection.$from.before(blockquoteDepth);
      const end = selection.$from.after(blockquoteDepth);
      const tr = state.tr;
      // 如果外层还是 blockquote（已经嵌套过），只 unwrap 最内层——用户手动嵌套的也拆了
      tr.replaceWith(start, end, node.content);
      view.dispatch(tr);
    } else {
      runCommand(wrapInBlockquoteCommand);
    }
    syncActive();
  }

  // 代码块：如果光标在 blockquote 内，插到 blockquote 后面（避免嵌套冲突）
  function insertCodeBlock() {
    const view = getView();
    if (!view) return;
    const { state } = view;
    const { selection } = state;

    // 向上找最近的 blockquote
    let bqDepth = -1;
    for (let depth = selection.$from.depth - 1; depth >= 0; depth--) {
      if (selection.$from.node(depth)?.type.name === 'blockquote') {
        bqDepth = depth;
        break;
      }
    }

    if (bqDepth >= 0) {
      const bqAfter = selection.$from.after(bqDepth);
      const codeBlockNode = state.schema.nodes.code_block.create();
      const tr = state.tr;
      tr.insert(bqAfter, codeBlockNode);
      // 光标移进新 code_block
      tr.setSelection(TextSelection.create(tr.doc, bqAfter + 1));
      view.dispatch(tr);
    } else {
      runCommand(createCodeBlockCommand);
    }
    syncActive();
  }

  // 打开时把下拉 / 弹出层贴到触发按钮正下方；再点一次关闭
  function toggleHeadingDropdown() {
    setHeadingDropdownOpen((open) => !open);
  }

  function toggleLinkPopover() {
    setLinkPopover((popover) => (popover.open ? { open: false, href: '' } : { open: true, href: '' }));
  }

  function toggleImagePopover() {
    setImagePopover((popover) => (popover.open ? { open: false, src: '' } : { open: true, src: '' }));
  }

  // 弹层坐标在 layout effect 里按锚点按钮矩形算：首帧即就位，避免先闪一下左上角
  useLayoutEffect(() => {
    const wrapElement = wrapRef.current;
    const toolbarElement = toolbarRef.current;
    if (!wrapElement || !toolbarElement) return;
    const menuFloor = toolbarElement.getBoundingClientRect().bottom - wrapElement.getBoundingClientRect().top;
    if (headingDropdownOpen && toolButtonRefs.current.heading) {
      setHeadingMenuPos(resolveMenuPosition(wrapElement, toolButtonRefs.current.heading, HEADING_MENU_WIDTH, menuFloor));
    }
    if (linkPopover.open && toolButtonRefs.current.link) {
      setLinkMenuPos(resolveMenuPosition(wrapElement, toolButtonRefs.current.link, POPOVER_MENU_WIDTH, menuFloor));
    }
    if (imagePopover.open && toolButtonRefs.current.image) {
      setImageMenuPos(resolveMenuPosition(wrapElement, toolButtonRefs.current.image, POPOVER_MENU_WIDTH, menuFloor));
    }
  }, [headingDropdownOpen, linkPopover.open, imagePopover.open]);

  function applyHeading(level: number) {
    if (level === 0) {
      runCommand(turnIntoTextCommand);
    } else {
      runCommand(wrapInHeadingCommand, level);
    }
    setHeadingDropdownOpen(false);
  }

  function applyLink(href: string) {
    const trimmed = href.trim();
    runCommand(toggleLinkCommand, trimmed ? { href: trimmed } : undefined);
    setLinkPopover({ open: false, href: '' });
  }

  function applyImage(src: string) {
    const trimmed = src.trim();
    if (!trimmed) {
      setImagePopover({ open: false, src: '' });
      return;
    }
    runCommand(insertImageCommand, { src: trimmed });
    setImagePopover({ open: false, src: '' });
  }

  // 弹出层：点击外部关闭 + Esc 关闭
  useEffect(() => {
    if (!headingDropdownOpen && !linkPopover.open && !imagePopover.open) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      // 触发按钮自己负责开合：别在 mousedown 阶段先关一次，否则 click 又把它打开（菜单永远关不掉）
      if (toolButtonRefs.current.heading?.contains(target)) return;
      if (toolButtonRefs.current.link?.contains(target)) return;
      if (toolButtonRefs.current.image?.contains(target)) return;
      if (headingDropdownOpen && headingDropdownRef.current && !headingDropdownRef.current.contains(target)) {
        setHeadingDropdownOpen(false);
      }
      if (linkPopover.open && linkPopoverRef.current && !linkPopoverRef.current.contains(target)) {
        setLinkPopover((p) => ({ ...p, open: false }));
      }
      if (imagePopover.open && imagePopoverRef.current && !imagePopoverRef.current.contains(target)) {
        setImagePopover((p) => ({ ...p, open: false }));
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setHeadingDropdownOpen(false);
        setLinkPopover((p) => ({ ...p, open: false }));
        setImagePopover((p) => ({ ...p, open: false }));
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [headingDropdownOpen, linkPopover.open, imagePopover.open]);

  // 粘贴图片处理
  useEffect(() => {
    if (loading) return;
    const view = getView();
    if (!view) return;
    function handlePaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();
          const file = item.getAsFile();
          if (!file) continue;
          const reader = new FileReader();
          reader.onload = () => {
            const src = reader.result as string;
            runCommand(insertImageCommand, { src });
          };
          reader.readAsDataURL(file);
          break;
        }
      }
    }
    view.dom.addEventListener('paste', handlePaste);
    return () => view.dom.removeEventListener('paste', handlePaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, getEditor]);

  // blockquote + code_block 边界键盘交互（ArrowUp/Down/Left/Right 退出边界、Backspace 转 paragraph）
  useEffect(() => {
    if (loading) return;
    const view = getView();
    if (!view) return;
    const offQuote = registerBlockquoteKeyHandler(view, syncSelection);
    const offCode = registerCodeBlockKeyHandler(view, syncSelection);
    const offLanguagePicker = registerLanguagePickerKeyHandler(view.dom);
    const offTitle = registerCodeBlockTitleObserver({
      containerElement: view.dom,
      isReadOnly: false,
      initialTitles: initialData.titles,
      onTitleChange: (allTitles) => {
        titlesStateRef.current = allTitles;
        const editor = getEditor();
        if (editor) {
          const rawMarkdown = editor.action(getMarkdown()) ?? '';
          const enriched = injectCodeBlockTitles(rawMarkdown, allTitles);
          onInputRef.current?.(enriched);
        }
      },
    });
    titleObserverRef.current = offTitle;
    return () => {
      offQuote();
      offCode();
      offLanguagePicker();
      offTitle.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, getEditor]);

  // 工具条激活态：监听选区变化
  useEffect(() => {
    if (loading) return;
    const view = getView();
    if (!view) return;
    const sync = () => syncSelection();
    sync();
    document.addEventListener('selectionchange', sync);
    view.dom.addEventListener('mouseup', sync);
    view.dom.addEventListener('keyup', sync);
    return () => {
      document.removeEventListener('selectionchange', sync);
      view.dom.removeEventListener('mouseup', sync);
      view.dom.removeEventListener('keyup', sync);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, getEditor]);

  // 目录跟随滚动：rAF 合并滚动事件，回调走 ref 避免每次滚动都重绑监听
  useEffect(() => {
    if (loading) return;
    const scroller = editorScrollRef.current;
    if (!scroller) return;
    let frame = 0;
    const report = () => {
      frame = 0;
      const view = getView();
      if (view) onOutlineScrollRef.current?.(findOutlineAnchor(view, scroller));
    };
    const handleScroll = () => {
      if (!frame) frame = requestAnimationFrame(report);
    };
    report();
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', handleScroll);
      if (frame) cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, getEditor, onOutlineScroll]);

  // 工具栏按钮数组（动态部分通过工厂注入）
  const tools = createToolbarTools({
    runCommand,
    toggleQuote: toggleBlockquote,
    insertCodeBlock,
    insertTable,
    insertDetailsBlock: () => runCommand(insertDetailsCommand),
    canUndo,
    canRedo,
    onHeadingClick: toggleHeadingDropdown,
    onLinkClick: toggleLinkPopover,
    onImageClick: toggleImagePopover,
  });

  return (
    <div ref={wrapRef} className={styles.wrap}>
      {/* 工具条：遍历 tools 工厂生成的按钮数组，动态拼 className（激活态 / 禁用态）
          onMouseDown preventDefault 是为了避免按钮抢焦点导致选区丢失；
          onMouseEnter 通过 getBoundingClientRect 算出 tooltip 的绝对定位坐标（按钮中上方）；
          groupAfter 集合决定某个按钮之后是否插入分组竖线 divider */}
      <div ref={toolbarRef} className={styles.toolbar} data-editor-toolbar="">
        {tools.map((tool) => (
          <Fragment key={tool.key}>
            <button
              type="button"
              ref={(element) => {
                toolButtonRefs.current[tool.key] = element;
              }}
              aria-label={tool.label}
              disabled={tool.disabled}
              className={`${styles.toolButton}${activeKeys.has(tool.key) ? ` ${styles.toolButtonActive}` : ''}${tool.disabled ? ` ${styles.toolButtonDisabled}` : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={(e) => {
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setTooltip({
                  text: tool.label,
                  left: rect.left + rect.width / 2,
                  top: rect.top - 6,
                });
              }}
              onMouseLeave={() => setTooltip(null)}
              onClick={tool.run}
            >
              <tool.Icon size={16} strokeWidth={1.8} className={styles.toolIcon} />
            </button>
            {groupAfter.has(tool.key) && <span className={styles.divider} aria-hidden />}
          </Fragment>
        ))}
        {/* 目录开关：与其它工具按钮同尺寸/同态，靠 margin-left:auto 顶到工具栏最右 */}
        {outlineToggle && (
          <button
            type="button"
            aria-label={outlineToggle.open ? '收起目录' : '展开目录'}
            aria-expanded={outlineToggle.open}
            aria-controls="editor-outline"
            className={`${styles.toolButton} ${styles.toolButtonTrailing}${outlineToggle.open ? ` ${styles.toolButtonActive}` : ''}`}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={(e) => {
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setTooltip({
                text: outlineToggle.open ? '收起目录' : '展开目录',
                left: rect.left + rect.width / 2,
                top: rect.top - 6,
              });
            }}
            onMouseLeave={() => setTooltip(null)}
            onClick={outlineToggle.onToggle}
          >
            <ListTree size={16} strokeWidth={1.8} className={styles.toolIcon} />
          </button>
        )}
      </div>

      {/* 按钮 hover tooltip：跟随鼠标位置绝对定位，transform 实现向上展开的小气泡 */}
      {tooltip && (
        <div
          className={styles.toolbarTooltip}
          style={{ left: tooltip.left, top: tooltip.top, transform: 'translate(-50%, -100%)' }}
        >
          {tooltip.text}
        </div>
      )}

      {/* 标题下拉：0 = 正文 / 1~6 = H1~H6，当前选区所在层级高亮；ref 用于点击外部关闭检测 */}
      {headingDropdownOpen && (
        <div
          ref={headingDropdownRef}
          className={styles.headingDropdown}
          style={{ left: headingMenuPos.left, top: headingMenuPos.top }}
        >
          {headingLevels.map((h) => (
            <button
              key={h.level}
              type="button"
              className={`${styles.headingItem}${currentHeadingLevel === h.level ? ` ${styles.headingItemActive}` : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyHeading(h.level)}
            >
              {/* 正文用普通字体，H1~H6 分别套用 headingL1~headingL6 字号样式 */}
              {h.level === 0 ? (
                <span className={styles.headingItemText}>{h.desc}</span>
              ) : (
                <span className={`${styles.headingItemText} ${styles[`headingL${h.level}`]}`}>{h.label}</span>
              )}
              {/* 快捷键与内置 headingKeymap 同一套：⌘⌥1~6；正文没有快捷键 */}
              {h.level > 0 && <span className={styles.headingItemDesc}>{`⌘⌥${h.level}`}</span>}
            </button>
          ))}
        </div>
      )}

      {/* 链接弹出层：Enter 确认 / Escape 取消 / 点击按钮取 previousElementSibling（即上面的 input）的值 */}
      {linkPopover.open && (
        <div
          ref={linkPopoverRef}
          className={styles.popover}
          style={{ left: linkMenuPos.left, top: linkMenuPos.top }}
        >
          <input
            type="text"
            className={styles.popoverInput}
            placeholder="粘贴或输入链接地址…"
            defaultValue={linkPopover.href}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyLink((e.target as HTMLInputElement).value);
              if (e.key === 'Escape') setLinkPopover({ open: false, href: '' });
            }}
          />
          <button
            type="button"
            className={styles.popoverSubmit}
            onClick={(e) => applyLink((e.currentTarget.previousElementSibling as HTMLInputElement).value)}
          >
            确定
          </button>
        </div>
      )}

      {/* 图片弹出层：结构同 link popover，placeholder 提示用户也可以直接 Ctrl+V 粘贴图片（见上方 paste 监听） */}
      {imagePopover.open && (
        <div
          ref={imagePopoverRef}
          className={styles.popover}
          style={{ left: imageMenuPos.left, top: imageMenuPos.top }}
        >
          <input
            type="text"
            className={styles.popoverInput}
            placeholder="粘贴图片 URL（或直接 Ctrl+V 粘贴图片）…"
            defaultValue={imagePopover.src}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyImage((e.target as HTMLInputElement).value);
              if (e.key === 'Escape') setImagePopover({ open: false, src: '' });
            }}
          />
          <button
            type="button"
            className={styles.popoverSubmit}
            onClick={(e) => applyImage((e.currentTarget.previousElementSibling as HTMLInputElement).value)}
          >
            插入
          </button>
        </div>
      )}

      {/* 标题行等页头内容：夹在工具栏与正文之间 */}
      {headerSlot}

      <div ref={editorScrollRef} className={cn(contentStyles.content, styles.editor)}>
        <Milkdown />
        {loading && <div className={styles.loading}>加载编辑器中…</div>}
      </div>
    </div>
  );
}

export default function MilkdownWrapper(props: Props) {
  return (
    <MilkdownProvider>
      <MilkdownEditor {...props} />
    </MilkdownProvider>
  );
}
