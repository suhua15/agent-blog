'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { X, GripHorizontal, MessageSquare, History, Lock } from 'lucide-react';
import { ResizeGripIcon } from '@/components/icons';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import AskConversation, { type AskConversationHandle } from '../../conversation';
import AskHistoryList from '../../history/AskHistoryList';
import styles from './index.module.css';

interface AskDialogProps {
  isOpen: boolean;
  onClose: () => void;
  quote?: string;
  heading?: string;
  articleSlug?: string;
  /** 文章**主键**：问答请求关联文章用它（slug 只留给本弹窗里的页面链接，如未登录引导） */
  articleId?: string;
  onNavigateHeading?: (heading: string) => void;
  /**
   * 本轮选区已被提问「消费」（`AskConversation` 在把选区挂上提问后回调）
   *
   * 选区是一次性的：它已经进了那条提问的气泡、也随请求进了库（`user/message` 的 `selection`）。
   * 外层据此清空选区状态，输入框上方那条「待发选区」随之消失 —— 留着会让人以为下一问还会引同一段。
   */
  onSelectionConsumed?: () => void;
}

interface Position {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

type DialogTab = 'current' | 'history';

/**
 * 划词问答弹窗（轻量浮窗）：
 * 1. 顶层独占一行：居中拖动按钮、靠右关闭按钮
 * 2. 次行：展示【> 问一问 基于选中内容进行提问】与【当前提问 / 历史问答】Tab 切换
 * 3. 遮罩层支持 ESC 键关闭
 * 4. 右下角调整大小图标：按住可缩放宽高
 */
export default function AskDialog({
  isOpen,
  onClose,
  quote,
  heading,
  articleSlug,
  articleId,
  onNavigateHeading,
  onSelectionConsumed,
}: AskDialogProps) {
  // 登录态来自 <SessionProvider>（服务端会话注入）：无请求、无「加载中」中间态，首帧即为确定答案
  const currentUser = useCurrentUser();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [activeTab, setActiveTab] = useState<DialogTab>('current');
  const [selectedSessionId, setSelectedSessionId] = useState<string | undefined>(undefined);
  /**
   * 当前这条会话是不是**从「历史问答」里挑的**（本弹窗自己铸的会话恒为 false）
   *
   * 只有它会去认领刷新影子：划词打开每次都要是一块干净的白板（见 `AskConversationProps.restorePendingSend`）。
   */
  const [sessionFromHistory, setSessionFromHistory] = useState(false);
  /**
   * 从「历史问答」里主动挑一个会话时的重挂载计数。
   * 用途：切换 Tab 只是切视图，对话组件必须保持挂载（否则会中断在途生成）；
   * 但从历史里挑另一个会话是「换一条对话」，需要一块干净的白板——
   * 靠 key 变化让 AskConversation 重挂载，从而拿到全新的消息 state。
   */
  const [resumeKey, setResumeKey] = useState(0);
  /** 对话层的命令面：ESC 要「先问在不在生成，再叫它停」 */
  const conversationRef = useRef<AskConversationHandle>(null);

  // ref 镜像 state，避免 useCallback 依赖链导致 resize 监听反复重建
  const positionRef = useRef<Position | null>(null);
  const sizeRef = useRef<Size | null>(null);
  useEffect(() => {
    positionRef.current = position;
  }, [position]);
  useEffect(() => {
    sizeRef.current = size;
  }, [size]);

  // ESC = 停止键，**不再是关闭键**：生成中中断这一轮，没在生成就什么都不做。
  // 关弹窗只能点右上角的 ×（或遮罩）—— 免得「想停」被当成「想走」，把这一轮连界面一起丢掉
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (conversationRef.current?.isGenerating()) conversationRef.current.stop();
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  /**
   * 弹窗边界修正（修正版）：
   * 核心思路与拖拽逻辑完全一致——保证弹窗整体在视口内，
   * 视口过窄（手机竖屏）时收敛宽度 + 贴左对齐，
   * 这样顶部居中的拖把手永远可见、可抓。
   */
  const clampDialogToViewport = useCallback(() => {
    const pos = positionRef.current;
    if (!pos) return; // 还没进入 floating 模式，flex 居中不需要修正
    if (!dialogRef.current) return;

    const rect = dialogRef.current.getBoundingClientRect();
    const dialogWidth = sizeRef.current?.width ?? rect.width;
    const dialogHeight = sizeRef.current?.height ?? rect.height;

    const padding = 10; // 边缘留白

    // --- 第一步：宽高收敛（视口比弹窗还小就缩） ---
    // 这里绝不能再拿 minWidth(460)/minHeight(440) 兜底：视口本身就窄于它们时（手机竖屏），
    // Math.max 会把弹窗强行撑回 460，反而顶出屏幕造成横向溢出。
    // 视口不够就按可用空间收敛，minWidth 只作为「拖拽缩放的下限」存在。
    const availableWidth = Math.max(1, window.innerWidth - padding * 2);
    const availableHeight = Math.max(1, window.innerHeight - padding * 2);

    let newWidth = dialogWidth;
    let newHeight = dialogHeight;
    let widthChanged = false;

    if (dialogWidth > availableWidth) {
      newWidth = availableWidth;
      widthChanged = true;
    }
    if (dialogHeight > availableHeight) {
      newHeight = availableHeight;
      widthChanged = true; // 复用这个标记，实际是"尺寸有变化"
    }
    if (widthChanged) {
      sizeRef.current = { width: newWidth, height: newHeight };
      setSize({ width: newWidth, height: newHeight });
    }

    // --- 第二步：位置修正（与拖拽逻辑完全一致） ---
    const maxX = window.innerWidth - newWidth - padding;
    const maxY = window.innerHeight - newHeight - padding;

    let newX = Math.min(Math.max(padding, pos.x), Math.max(padding, maxX));
    let newY = Math.min(Math.max(padding, pos.y), Math.max(padding, maxY));

    // 弹窗贴右边界时，如果视口窄到 maxX < padding，贴左对齐保证可见
    if (maxX < padding) {
      newX = 0;
    }
    if (maxY < padding) {
      newY = 0;
    }

    if (newX !== pos.x || newY !== pos.y) {
      positionRef.current = { x: newX, y: newY };
      setPosition({ x: newX, y: newY });
    }
  }, []); // 无依赖：读 ref 不读 state，不会因位置变化重建

  // 监听浏览器窗口 resize，自动修正弹窗位置
  useEffect(() => {
    if (!isOpen) return;

    const handleWindowResize = () => {
      clampDialogToViewport();
    };

    window.addEventListener('resize', handleWindowResize);
    // 弹窗打开时也立即修正一次（应对"先缩小浏览器，再打开弹窗"的场景）
    // setTimeout 到下一帧，避免与首次渲染竞争
    const timer = requestAnimationFrame(() => clampDialogToViewport());

    return () => {
      window.removeEventListener('resize', handleWindowResize);
      cancelAnimationFrame(timer);
    };
  }, [isOpen, clampDialogToViewport]);

  // 窗口拖动开始
  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      if (!dialogRef.current) return;

      const rect = dialogRef.current.getBoundingClientRect();
      const initialPos = position || { x: rect.left, y: rect.top };
      const startX = e.clientX;
      const startY = e.clientY;

      // 拖动中可以通过改变鼠标样式或状态（此处直接计算坐标）
      const handleMouseMove = (moveEvent: MouseEvent) => {
        const deltaX = moveEvent.clientX - startX;
        const deltaY = moveEvent.clientY - startY;

        const currentWidth = rect.width;
        const currentHeight = rect.height;

        const maxX = Math.max(10, window.innerWidth - currentWidth - 10);
        const maxY = Math.max(10, window.innerHeight - currentHeight - 10);

        const newX = Math.min(Math.max(10, initialPos.x + deltaX), maxX);
        const newY = Math.min(Math.max(10, initialPos.y + deltaY), maxY);

        setPosition({ x: newX, y: newY });
      };

      const handleMouseUp = () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    },
    [position],
  );

  // 窗口尺寸调整开始
  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!dialogRef.current) return;

      const rect = dialogRef.current.getBoundingClientRect();
      if (!position) {
        setPosition({ x: rect.left, y: rect.top });
      }

      const currentLeft = position ? position.x : rect.left;
      const currentTop = position ? position.y : rect.top;
      const startX = e.clientX;
      const startY = e.clientY;
      const startWidth = rect.width;
      const startHeight = rect.height;

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const deltaX = moveEvent.clientX - startX;
        const deltaY = moveEvent.clientY - startY;

        // 460/440 是「拖拽缩放的下限」，但视口比它还小时必须让位给可用空间，
        // 否则 maxWidth 会等于 minWidth，把弹窗顶出屏幕（横向溢出）。
        const preferredMinWidth = 460;
        const preferredMinHeight = 440;
        const maxWidth = Math.max(1, window.innerWidth - currentLeft - 16);
        const maxHeight = Math.max(1, window.innerHeight - currentTop - 16);
        const floorWidth = Math.min(preferredMinWidth, maxWidth);
        const floorHeight = Math.min(preferredMinHeight, maxHeight);

        const newWidth = Math.min(Math.max(floorWidth, startWidth + deltaX), maxWidth);
        const newHeight = Math.min(Math.max(floorHeight, startHeight + deltaY), maxHeight);

        setSize({ width: newWidth, height: newHeight });
      };

      const handleMouseUp = () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    },
    [position],
  );

  if (!isOpen) return null;

  const headerTitle = quote ? '问一问 基于选中内容进行提问' : '问一问 基于全文进行提问';

  return (
    <div className={styles.mask}>
      <div
        className={`${styles.dialog} ${position ? styles.dialogFloating : ''}`}
        ref={dialogRef}
        style={{
          ...(position
            ? {
                left: `${position.x}px`,
                top: `${position.y}px`,
              }
            : {}),
          ...(size
            ? {
                width: `${size.width}px`,
                height: `${size.height}px`,
                // 用户拖拽定过尺寸后，CSS 里的默认高度区间一律让位：
                // max-height 会挡住向上拖，min-height 会把向下拖的结果强行撑回去。
                maxHeight: 'none',
                minHeight: 0,
              }
            : {}),
        }}
      >
        {/* 第一行：顶层控制栏（居中拖动把手，靠右关闭按钮，独占一行） */}
        <div className={styles.topControlBar}>
          <div className={styles.topControlSpacer} />

          <div className={styles.dragHandle} onMouseDown={handleDragStart} title="按住拖拽移动弹窗">
            <GripHorizontal size={18} />
          </div>

          <button className={styles.closeButton} onClick={onClose} title="关闭">
            <X size={16} />
          </button>
        </div>

        {/* 第二行：标题与 Tab 切换栏（左侧展示【> 问一问 基于选中内容进行提问】，右侧展示 Tab 切换按钮） */}
        <div className={styles.headerRow}>
          <div className={styles.title}>
            <span className={styles.titleAccent}>❯</span> {headerTitle}
          </div>

          <div className={styles.tabGroup}>
            <button
              type="button"
              className={`${styles.tabButton} ${activeTab === 'current' ? styles.tabButtonActive : ''}`}
              onClick={() => setActiveTab('current')}
            >
              <MessageSquare size={13} className={styles.tabIcon} />
              当前提问
            </button>
            <button
              type="button"
              className={`${styles.tabButton} ${activeTab === 'history' ? styles.tabButtonActive : ''} ${!currentUser ? styles.tabButtonDisabled : ''}`}
              onClick={() => {
                if (currentUser) {
                  setActiveTab('history');
                }
              }}
              disabled={!currentUser}
              title={!currentUser ? '登录后查看历史问答' : undefined}
            >
              {!currentUser ? (
                <Lock size={12} className={styles.tabIcon} />
              ) : (
                <History size={13} className={styles.tabIcon} />
              )}
              历史问答
            </button>
          </div>
        </div>

        {/* 顶部不再有选区引用条：引用随**每一轮提问**进气泡（`AskMessageItemView` 的引用行）。
            顶部那条是会话级的单值，一换选区就被覆盖 —— 历史引用因此无处可看。 */}

        {/* 主体内容区：登录与游客都进对话（游客身份由额度接口确认）；Tab 切换不变 */}
        <>
            {/*
              用 CSS 隐藏而不是条件卸载：
              「历史问答」只是一个视图切换，卸载 AskConversation 会连带中断在途生成
              （它的卸载清理会 abort），切回来又会重新拉取历史、把正在流式输出的回答丢掉。
              保持挂载则生成照跑，切回来还能看到完整结果。
            */}
            <div className={activeTab === 'current' ? styles.tabPanel : styles.tabPanelHidden}>
              <AskConversation
                key={resumeKey}
                ref={conversationRef}
                isActive={activeTab === 'current'}
                quote={quote}
                articleSlug={articleSlug}
                heading={heading}
                articleId={articleId}
                onNavigateHeading={onNavigateHeading}
                onSelectionConsumed={onSelectionConsumed}
                sessionId={selectedSessionId}
                onSessionCreated={(id) => {
                  // 本弹窗自己铸的会话（新对话）：它不走「从历史打开」那条路，也就不会认领刷新影子
                  setSessionFromHistory(false);
                  setSelectedSessionId(id);
                }}
                restorePendingSend={sessionFromHistory}
              />
            </div>
            {activeTab === 'history' && (
              <AskHistoryList
                isLoggedIn={!!currentUser}
                onResumeSession={(id) => {
                  setActiveTab('current');
                  // 「从历史打开」= 这一条会话有死轮时，可以把那条没落库的提问恢复出来重试
                  setSessionFromHistory(true);
                  // 点到的就是当前这条会话：保持挂载即可，
                  // 别为一次无意义的点击重挂载，白白打断正在进行的生成。
                  if (id === selectedSessionId) return;
                  setSelectedSessionId(id);
                  setResumeKey((previous) => previous + 1);
                }}
              />
            )}
        </>

        {/* 右下角缩放把手 */}
        <div className={styles.resizeHandle} onMouseDown={handleResizeStart} title="按住调整窗口大小">
          <ResizeGripIcon size={10} className={styles.resizeIcon} strokeWidth={1.5} />
        </div>
      </div>
    </div>
  );
}
