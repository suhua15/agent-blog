'use client';

import { useState, useEffect, useRef, useLayoutEffect, useCallback } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, ExternalLink, Search, Loader2 } from 'lucide-react';
import Link from 'next/link';
import Pagination from '@/components/ui/Pagination';
import AskMessageItemView from '../../conversation/ui/AskMessageItemView';
import type { TurnOutcome } from '@/agent/events/turnOutcome';
import type { AskMessageItem } from '../../conversation/types';
import { projectionToMessageItems } from '../../utils/sessionTimeline';
import styles from './index.module.css';

/** 搜索防抖：停止输入 250ms 后才带 q 请求服务端（与 ArchiveSearch 同一口径） */
const DEBOUNCE_MS = 250;

export interface HistorySessionItem {
  id: string;
  title?: string | null;
  articleSlug?: string | null;
  articleTitle?: string | null;
  quote?: string | null;
  heading?: string | null;
  totalTokens?: number;
  createdAt: string;
  updatedAt: string;
  lastMessage?: {
    id: string;
    /** user / assistant 为真实问答，system 为系统提示（如免费额度不足） */
    role: string;
    content: string;
    createdAt: string;
    /** 本轮怎么结束的（`ok` / `aborted` / `interrupted` / `error`；非助手行没有） */
    outcome?: TurnOutcome | null;
    /** 本轮结束原因的细粒度错误码（P0-10，如 "length_truncated"） */
    errorCode?: string | null;
  } | null;
}

interface AskHistoryListProps {
  /** 用户已登录（决定是否发起数据请求） */
  isLoggedIn: boolean;
  /** 点击某条历史卡片或"继续会话"按钮时触发，通知父组件切换回当前提问 Tab 并选中该会话 */
  onResumeSession: (sessionId: string) => void;
}

/** 格式化简短时间：MM-DD HH:mm（ISO 字符串与毫秒时间戳都行） */
function formatTime(time: string | number): string {
  if (!time) return '';
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hours}:${minutes}`;
}

/**
 * 预览行 → 消息项：`role` 是服务端下发的裸字符串，这里做**唯一一次**收窄
 *
 * 未知 `role` 按系统提示处理（宁可少一个徽标，也不要把它当回答渲染）；收窄放在这里，
 * 是为了让下面的组件不必再写 `as`。
 */
function toPreviewMessageItem(row: NonNullable<HistorySessionItem['lastMessage']>, timeStr: string): AskMessageItem {
  const base = { id: row.id, content: row.content, timeStr, createdAt: row.createdAt };
  if (row.role === 'user') return { ...base, role: 'user' };
  if (row.role === 'assistant') {
    return { ...base, role: 'assistant', outcome: row.outcome ?? undefined, errorCode: row.errorCode };
  }
  return { ...base, role: 'system' };
}

/**
 * 历史问答列表（对齐控制台终端风格，支持内联展开完整多轮问答流）：
 * 搜索与分页都在服务端（`GET /api/ask/sessions` 收 `q` / `pageNum`），每页只放当前页，翻页是整体换页。
 */
export default function AskHistoryList({ isLoggedIn, onResumeSession }: AskHistoryListProps) {
  /** 当前页的服务端结果：翻页整段替换，不再往尾部追加 */
  const [historySessions, setHistorySessions] = useState<HistorySessionItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  /** 页码器的两个数字：都按服务端响应写回（页码越界由服务端夹住） */
  const [pageNum, setPageNum] = useState(1);
  const [total, setTotal] = useState(0);
  /** 输入框原值（即时回显） */
  const [searchQuery, setSearchQuery] = useState('');
  /** 防抖后的搜索词：它的变化才触发请求 */
  const [debouncedQuery, setDebouncedQuery] = useState('');
  /** 请求序号：每次取数自增，只认最后一次发出的响应（慢响应不得盖住新页） */
  const requestSeqRef = useRef(0);

  /** 当前处于展开状态的卡片 id 集合 */
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  /**
   * 缓存各会话的完整消息项：sessionId -> 已摊平的消息项（轨迹已挂在对应回答上）
   *
   * 存**映射结果**而不是原始投影：映射在拉取时算一次即可，渲染时不必重跑
   *（展开态下每次输入都会重渲一轮）。
   */
  const [sessionDetails, setSessionDetails] = useState<Record<string, AskMessageItem[]>>({});
  /** 正在拉取完整消息的会话 id 集合 */
  const [loadingDetailIds, setLoadingDetailIds] = useState<Set<string>>(new Set());

  /** 内容实际超出 3 行、需要显示展开按钮的卡片 id 集合 */
  const [overflowedIds, setOverflowedIds] = useState<Set<string>>(new Set());
  /** 每条卡片的 content 容器 ref，key 为 session id */
  const contentRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // --- 搜索防抖：停止输入 250ms 后把词交给下面的取数 effect ---
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  /** 取某一页（整体替换列表）：`query` 非空才带 `q`，页码与总数都听服务端的 */
  const loadPage = useCallback(async (targetPage: number, query: string) => {
    const seq = (requestSeqRef.current += 1);
    setIsLoading(true);
    try {
      const params = new URLSearchParams({ pageNum: String(targetPage) });
      if (query) params.set('q', query);
      const res = await fetch(`/api/ask/sessions?${params.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      // 期间又发了新请求（翻页 / 改了搜索词）⇒ 这一份过期，整段丢弃
      if (seq !== requestSeqRef.current) return;
      setHistorySessions(Array.isArray(data.sessions) ? data.sessions : []);
      setPageNum(typeof data.pageNum === 'number' ? data.pageNum : targetPage);
      setTotal(typeof data.total === 'number' ? data.total : 0);
    } catch (err) {
      console.error('拉取问答历史失败:', err);
    } finally {
      if (seq === requestSeqRef.current) setIsLoading(false);
    }
  }, []);

  // --- 首屏与搜索：搜索词一变就回第 1 页（搜索在服务端做，客户端不再过滤） ---
  useEffect(() => {
    if (!isLoggedIn) return;
    // 取数本来就得在 effect 里发起（首屏与搜索都靠它）⇒ 加载态只能同步置上，这里刻意豁免那条规则
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPage(1, debouncedQuery);
    // 词变了或卸载：作废在途响应，免得旧页盖住新列表
    return () => {
      requestSeqRef.current += 1;
    };
  }, [isLoggedIn, debouncedQuery, loadPage]);

  // --- 溢出检测：测量折叠态预览内容是否超过 3 行（约 80px） ---
  useLayoutEffect(() => {
    if (historySessions.length === 0) return;

    const newOverflowed = new Set<string>();
    contentRefs.current.forEach((el, id) => {
      if (el.scrollHeight > el.clientHeight + 2) {
        newOverflowed.add(id);
      }
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOverflowedIds(newOverflowed);
  }, [historySessions]);

  // --- 展开/收起切换逻辑（异步加载完整消息流） ---
  async function toggleExpand(id: string) {
    const isCurrentlyExpanded = expandedIds.has(id);

    if (isCurrentlyExpanded) {
      // 收起
      setExpandedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      return;
    }

    // 展开：标记为展开态
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });

    // 若本地无完整消息缓存，异步拉取该会话完整记录
    if (!sessionDetails[id] && !loadingDetailIds.has(id)) {
      setLoadingDetailIds((prev) => new Set(prev).add(id));
      try {
        // 消息与轨迹在同一次快照里（详情端点的投影）：一次请求、一次映射
        const sessionRes = await fetch(`/api/ask/sessions/${id}`);
        if (sessionRes.ok) {
          const data = await sessionRes.json();
          if (Array.isArray(data.session?.turns)) {
            setSessionDetails((prev) => ({
              ...prev,
              [id]: projectionToMessageItems(
                {
                  turns: data.session.turns,
                  // 压缩证据缺失只是少一条分隔行，不影响展开
                  compactions: Array.isArray(data.session.compactions) ? data.session.compactions : [],
                  // 轨迹与提示缺失不是致命错误：问答照常展开，只是这一轮看不到执行过程
                  notices: Array.isArray(data.session.notices) ? data.session.notices : [],
                  steps: Array.isArray(data.session.steps) ? data.session.steps : [],
                },
                { formatTime },
              ),
            }));
          }
        }
      } catch (err) {
        console.error('加载完整会话详情失败:', err);
      } finally {
        setLoadingDetailIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  }

  function setContentRef(id: string, el: HTMLDivElement | null) {
    if (el) {
      contentRefs.current.set(id, el);
    } else {
      contentRefs.current.delete(id);
    }
  }

  return (
    <div className={styles.historyContainer}>
      <div className={styles.historyHeader}>
        <div className={styles.historyTitleRow}>
          <span className={styles.historyTitleText}>{'// 问答历史索引'}</span>
          <Link href="/admin?menu=myask" className={styles.historyAllLink}>
            进入控制台完整问答 <ExternalLink size={12} />
          </Link>
        </div>

        {/* 顶部搜索栏（对齐 SessionSidebar） */}
        <div className={styles.searchWrapper}>
          <Search size={13} className={styles.searchIcon} />
          <input
            type="text"
            className={styles.searchInput}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索历史提问、文章、章节与回复..."
          />
        </div>
      </div>

      <div className={styles.historyList}>
        {isLoading ? (
          <div className={styles.emptyTip}>
            <Loader2 size={16} className="animate-spin" />
            <span>正在加载历史问答记录...</span>
          </div>
        ) : historySessions.length === 0 ? (
          <div className={styles.emptyTip}>{searchQuery ? '未检索到相关问答记录' : '暂无历史问答记录'}</div>
        ) : (
          historySessions.map((item) => {
            const hasQuote = !!item.quote;
            const hasAnswer = !!item.lastMessage?.content;
            const hasContent = hasQuote || hasAnswer;
            const isExpanded = expandedIds.has(item.id);
            const isDetailLoading = loadingDetailIds.has(item.id);
            const fullMessages = sessionDetails[item.id];
            // 超出 3 行或已有完整多轮会话时均支持展开/收起
            const canToggle = overflowedIds.has(item.id) || (fullMessages && fullMessages.length > 1);

            return (
              <div key={item.id} className={`${styles.historyCard} ${isExpanded ? styles.historyCardExpanded : ''}`}>
                {/* 卡片头部：提问标题与时间 */}
                <div className={styles.historyCardTop}>
                  <div className={styles.historyQuestion}>
                    <span className={styles.historyPromptSymbol}>❯</span>
                    <span>
                      {item.title || (item.lastMessage?.content ? item.lastMessage.content.slice(0, 30) : '问答会话')}
                    </span>
                  </div>
                  {/* 列表按**创建时间**排 ⇒ 卡片也显示创建时间，否则「看着乱序」 */}
                  <span className={styles.historyTime}>{formatTime(item.createdAt)}</span>
                </div>

                {/* 展开态：展示该会话完整多轮问答流 */}
                {isExpanded ? (
                  <div className={styles.historyFullConversation}>
                    {hasQuote && <div className={styles.historyQuote}>▌ 划词引用：{item.quote}</div>}

                    {isDetailLoading ? (
                      <div className={styles.historyDetailLoading}>
                        <Loader2 size={14} className="animate-spin" />
                        <span>加载完整会话记录中...</span>
                      </div>
                    ) : fullMessages && fullMessages.length > 0 ? (
                      fullMessages.map((msg) => (
                        <AskMessageItemView
                          key={msg.id}
                          msg={msg}
                          steps={msg.role === 'assistant' ? msg.steps : undefined}
                        />
                      ))
                    ) : (
                      // 兜底只显示 lastMessage
                      hasAnswer && (
                        <AskMessageItemView
                          msg={toPreviewMessageItem(item.lastMessage!, formatTime(item.lastMessage!.createdAt))}
                        />
                      )
                    )}
                  </div>
                ) : (
                  // 折叠态：显示简短预览与渐变遮罩
                  hasContent && (
                    <div ref={(el) => setContentRef(item.id, el)} className={styles.historyContent}>
                      {hasQuote && <div className={styles.historyQuote}>▌ 引用：{item.quote}</div>}
                      {hasAnswer && <div className={styles.historyAnswer}>{item.lastMessage!.content}</div>}
                    </div>
                  )
                )}

                {/* 卡片底栏：Meta 标签与操作按钮 */}
                <div className={styles.historyFooter}>
                  <div className={styles.historyMetaGroup}>
                    {item.articleTitle && (
                      <span className={styles.historyArticleTag} title={item.articleTitle}>
                        《{item.articleTitle}》
                      </span>
                    )}
                    {item.heading && (
                      <span className={styles.historyTag} title={item.heading}>
                        § {item.heading}
                      </span>
                    )}
                    {typeof item.totalTokens === 'number' && item.totalTokens > 0 && (
                      <span
                        className={styles.historyTokenTag}
                        title="本会话累计吞吐量：各步模型调用的输入 + 输出之和（缓存命中含在输入里）；不是当前上下文占用，也不等于实收额度"
                      >
                        {item.totalTokens.toLocaleString()} tokens 吞吐量
                      </span>
                    )}
                  </div>

                  {canToggle && (
                    <button type="button" className={styles.historyExpandButton} onClick={() => toggleExpand(item.id)}>
                      {isExpanded ? (
                        <>
                          <ChevronUp size={12} /> 收起
                        </>
                      ) : (
                        <>
                          <ChevronDown size={12} /> 展开完整对话
                        </>
                      )}
                    </button>
                  )}

                  <button type="button" className={styles.historySwitchButton} onClick={() => onResumeSession(item.id)}>
                    <ArrowLeft size={12} /> 继续会话
                  </button>
                </div>
              </div>
            );
          })
        )}

        {/* 页码器：切页即整段换页；「翻页途中总数变了」的提示它自己在内部弹，这里不写。
            弹窗这边宽度够 ⇒ 步进钮用文字（控制台侧栏窄，那边用默认的纯箭头）。 */}
        <Pagination
          page={pageNum}
          total={total}
          isLoading={isLoading}
          onChange={(nextPage) => void loadPage(nextPage, debouncedQuery)}
          leftArrow="上一页"
          rightArrow="下一页"
        />
      </div>
    </div>
  );
}
