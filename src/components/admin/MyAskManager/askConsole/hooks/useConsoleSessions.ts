'use client';

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { ConsoleSessionItem, ConsoleMessageItem, QuotaData } from '../types';
import type { AskUserSendState } from '@/components/ask/conversation/types';
import { formatRelativeTime } from '../utils';
import { FREE_BUDGET_DEFAULTS } from '@/agent/quota/budget';
import { fetchSessionMessagesWithSteps } from '../services/sessionMessages';
import { createClientSessionId } from '@/components/ask/conversation/services/streamServerTurn';
import { useStickToBottom } from '@/components/ask/hooks/useStickToBottom';
import type { StreamUsageAtom } from '@/agent/prompt/prompt';

/** 服务端 /api/ask/sessions 列表返回的 lastMessage 字段 */
interface RawLastMessage {
  content: string;
  role: string;
  createdAt: string;
}

/** 服务端 /api/ask/sessions 列表返回的单条会话 */
interface RawSessionListItem {
  id: string;
  title: string;
  articleSlug?: string;
  articleTitle?: string;
  heading?: string;
  quote?: string;
  mode: 'free' | 'own' | 'mixed';
  totalTokens?: number;
  updatedAt: string;
  lastMessage?: RawLastMessage | null;
}

/** 搜索输入的防抖时长（与 `articles/ArchiveSearch.tsx` 同一档，两处手感应一致） */
const SEARCH_DEBOUNCE_MS = 250;

/** 服务端列表项 → 控制台会话项（预览行只当占位：真正的一轮由 `loadSessionMessages` 拉） */
function toSessionItem(s: RawSessionListItem): ConsoleSessionItem {
  return {
    id: s.id,
    title: s.title || '无标题问答',
    articleTitle: s.articleTitle,
    articleSlug: s.articleSlug,
    heading: s.heading,
    quote: s.quote,
    mode: s.mode || 'free',
    totalTokens: s.totalTokens || 0,
    updatedAt: formatRelativeTime(s.updatedAt),
    messages: s.lastMessage
      ? [
          {
            id: `last_${s.id}`,
            role: s.lastMessage.role as 'user' | 'assistant',
            content: s.lastMessage.content,
            timeStr: formatRelativeTime(s.lastMessage.createdAt),
          },
        ]
      : [],
    messagesLoaded: false,
  };
}

/** 取一页会话（页码从 1 起）；返回 `null` = 请求失败，由调用方决定怎么说 */
async function fetchSessionPage(pageNum: number, query: string) {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  params.set('pageNum', String(Math.max(1, pageNum)));

  const res = await fetch(`/api/ask/sessions?${params.toString()}`);
  if (!res.ok) return null;

  const data = (await res.json()) as {
    sessions?: RawSessionListItem[];
    pageNum?: number;
    total?: number;
  };
  return {
    items: (data.sessions ?? []).map(toSessionItem),
    pageNum: data.pageNum ?? Math.max(1, pageNum),
    total: data.total ?? 0,
  };
}

/** 合并一页结果进本地 store：只刷新标量，**保住已加载的消息数组**（覆盖会把刚答完的一轮抹掉） */
function mergeItems(prev: ConsoleSessionItem[], incoming: ConsoleSessionItem[]): ConsoleSessionItem[] {
  const incomingById: Record<string, ConsoleSessionItem> = {};
  for (const item of incoming) incomingById[item.id] = item;

  const merged = prev.map((item) => {
    const fresh = incomingById[item.id];
    if (!fresh) return item;
    return { ...item, ...fresh, messages: item.messages, messagesLoaded: item.messagesLoaded };
  });

  const known = new Set(prev.map((item) => item.id));
  return [...merged, ...incoming.filter((item) => !known.has(item.id))];
}

export function useConsoleSessions() {
  // ============ 核心状态 ============
  const [sessions, setSessions] = useState<ConsoleSessionItem[]>([]);
  /** 当前页要显示的会话 id（按创建时间倒序）；条目本身常驻 `sessions` ⇒ 翻页不会把右侧正在看的对话清空 */
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [isLoadingSessions, setIsLoadingSessions] = useState<boolean>(true);
  /** 页码器的两个数字（总数也拿去当「列表被别处改动」的判据） */
  const [pageNum, setPageNum] = useState(1);
  const [total, setTotal] = useState(0);
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [quota, setQuota] = useState<QuotaData>({
    limitTokens: 10000,
    usedTokens: 0,
    remainingTokens: 10000,
    isExhausted: false,
    sessionBudgetTokens: FREE_BUDGET_DEFAULTS.contextTokensPerSession,
    // 三个固定数等服务端算（提示词与封装规则只在服务端）：拉取前按 0，不猜
    systemPromptTokens: 0,
    toolTokens: 0,
    turnEnvelopeTokens: 0,
    conversationBaselineTokens: 0,
  });

  // ============ UI 状态 ============
  const [searchQuery, setSearchQuery] = useState('');
  const [input, setInput] = useState('');
  const [showCostDetail, setShowCostDetail] = useState(false);
  const [toast, setToast] = useState('');
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [targetSession, setTargetSession] = useState<ConsoleSessionItem | null>(null);

  // ============ refs ============
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  /** 已经生效的搜索词：用来跳过挂载那一次（首屏由初始化那座 effect 拉，别重复请求一次） */
  const appliedQueryRef = useRef<string | null>(null);
  /** 列表请求序号：迟到的响应必须丢弃（翻页与搜索会互相追尾，旧的回来会盖住新的） */
  const listSeqRef = useRef(0);

  // ============ Toast ============
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 3000);
  }, []);

  // ============ 配额 ============
  const fetchQuota = useCallback(async (sessionId?: string) => {
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    try {
      const res = await fetch(`/api/ask/quota${query}`);
      if (res.ok) {
        const data = await res.json();
        setQuota(data);
      }
    } catch {
      // 静默处理
    }
  }, []);

  // 换会话就重取：圆环的历史基线（模型视图）是按会话算的，不换会一直是 0
  useEffect(() => {
    async function loadQuotaForSession() {
      if (activeSessionId) await fetchQuota(activeSessionId);
    }
    void loadQuotaForSession();
  }, [activeSessionId, fetchQuota]);

  /** 本地标记「已用尽」（与划词弹窗的 `markExhausted` 同一动作）：被服务端拒掉之后立刻降档，免得反复撞墙 */
  const markExhausted = useCallback(() => {
    setQuota((prev) => ({ ...prev, isExhausted: true, remainingTokens: 0 }));
  }, []);

  const quotaPercent = useMemo(() => {
    if (quota.limitTokens <= 0) return 0;
    const pct = (quota.usedTokens / quota.limitTokens) * 100;
    return Math.min(100, Math.max(0, Math.round(pct)));
  }, [quota]);

  // ============ 初始化：拉全量会话列表 + 配额 + 默认选中第一个 ============
  useEffect(() => {
    let isCancelled = false;

    async function loadInitialData() {
      setIsLoadingSessions(true);
      try {
        const [sessionsRes, quotaRes] = await Promise.all([
          fetch('/api/ask/sessions'),
          fetch('/api/ask/quota'),
        ]);

        if (!isCancelled && quotaRes.ok) {
          const quotaData = await quotaRes.json();
          setQuota(quotaData);
        }

        if (!isCancelled && sessionsRes.ok) {
          const sessionsData = (await sessionsRes.json()) as {
            sessions?: RawSessionListItem[];
            pageNum?: number;
            total?: number;
          };
          const items: ConsoleSessionItem[] = (sessionsData.sessions ?? []).map(toSessionItem);

          setSessions(items);
          setVisibleIds(items.map((item) => item.id));
          setPageNum(sessionsData.pageNum ?? 1);
          setTotal(sessionsData.total ?? 0);
          appliedQueryRef.current = '';

          // 默认选中第一个并拉取首屏消息
          if (items.length > 0) {
            const firstId = items[0].id;
            setActiveSessionId(firstId);

            try {
              const payload = await fetchSessionMessagesWithSteps(firstId);
              if (!isCancelled && payload) {
                const { detail, messages } = payload;

                setSessions((prev) =>
                  prev.map((s) => {
                    if (s.id !== firstId) return s;
                    return {
                      ...s,
                      messages,
                      messagesLoaded: true,
                      mode: detail.mode || s.mode,
                      totalTokens: detail.totalTokens ?? s.totalTokens,
                      title: detail.title || s.title,
                      quote: detail.quote || s.quote,
                      heading: detail.heading || s.heading,
                      articleTitle: detail.articleTitle || s.articleTitle,
                      articleSlug: detail.articleSlug || s.articleSlug,
                    };
                  }),
                );
              }
            } catch {
              // 静默降级
            }
          }
        }
      } catch {
        if (!isCancelled) {
          showToast('获取会话列表失败，请刷新重试');
        }
      } finally {
        if (!isCancelled) {
          setIsLoadingSessions(false);
        }
      }
    }

    void loadInitialData();

    return () => {
      isCancelled = true;
    };
  }, [showToast]);

  // ============ 分页 + 服务端搜索 ============
  /**
   * 拉第 `targetPage` 页并**整页替换**可见列表。
   * 【删除后为什么要重取当前页】删除会让后面的行整体上移 ⇒ 不重取就会静默少一条（见 `02` §P0-24）。
   */
  const loadSessionPage = useCallback(async (targetPage: number, query: string) => {
    const seq = ++listSeqRef.current;
    let page = await fetchSessionPage(targetPage, query);
    // 页为空（本页最后几条被删 / 别处删了）⇒ 退页，别把人停在空页上
    while (page && page.items.length === 0 && page.pageNum > 1) {
      page = await fetchSessionPage(page.pageNum - 1, query);
    }
    if (!page || seq !== listSeqRef.current) return;

    setSessions((prev) => mergeItems(prev, page.items));
    setVisibleIds(page.items.map((item) => item.id));
    setPageNum(page.pageNum);
    setTotal(page.total);
  }, []);

  /** 页码器切页（页码越界由服务端夹回） */
  const goToPage = useCallback(
    (targetPage: number) => {
      void loadSessionPage(targetPage, searchQuery);
    },
    [loadSessionPage, searchQuery],
  );

  /** 搜索在**服务端**做（分页后本地过滤会把还没加载的旧会话静默判成搜不到）；输入停 250ms 才发，页码回 1 */
  useEffect(() => {
    const query = searchQuery.trim();
    if (query === appliedQueryRef.current) return;

    const timer = setTimeout(() => {
      appliedQueryRef.current = query;
      void loadSessionPage(1, query);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [searchQuery, loadSessionPage]);

  // ============ 按需加载单会话完整消息流水 ============
  const loadSessionMessages = useCallback(
    async (sessionId: string) => {
      setIsLoadingMessages(true);
      try {
        const payload = await fetchSessionMessagesWithSteps(sessionId);
        if (payload) {
          const { detail, messages } = payload;

          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId) return s;
              // 没落库的提问服务端那边**永远没有**（开轮事务整笔回滚）⇒ 装载时接回末尾，别把它冲掉
              const unsent = s.messages.filter((m) => m.role === 'user' && m.send?.state === 'failed');
              return {
                ...s,
                messages: [...messages, ...unsent],
                messagesLoaded: true,
                mode: detail.mode || s.mode,
                totalTokens: detail.totalTokens ?? s.totalTokens,
                title: detail.title || s.title,
                quote: detail.quote || s.quote,
                heading: detail.heading || s.heading,
                articleTitle: detail.articleTitle || s.articleTitle,
                articleSlug: detail.articleSlug || s.articleSlug,
              };
            }),
          );
        }
      } catch {
        showToast('获取会话详情失败');
      } finally {
        setIsLoadingMessages(false);
      }
    },
    [showToast],
  );

  // ============ 切换选中会话 ============
  const selectSession = useCallback(
    (sessionId: string) => {
      setActiveSessionId(sessionId);
      const target = sessions.find((s) => s.id === sessionId);
      if (!target?.messagesLoaded) {
        void loadSessionMessages(sessionId);
      }
    },
    [sessions, loadSessionMessages],
  );

  // ============ 开一条新对话（**不落库**） ============
  /**
   * 只把选中置空：真正的会话行由服务端在**开轮事务**里随第一轮建出来（M8 合一），
   * 到这里连身份都还没铸（铸在发送前的 `ensureActiveSession`）。
   * 从前这里直接 POST 建一条空会话 —— 那是唯一「点一下就多一行」的 UI 路径（会话只能由提问产生）。
   */
  const beginNewConversation = useCallback(() => {
    setActiveSessionId('');
  }, []);

  // ============ 确保有活跃会话（发送前调用：没有就**铸一个身份**） ============
  /**
   * **不发请求**（M8 起没有「建会话」端点）：铸一个 UUID 当会话身份，并本地插一条乐观会话项。
   * ⚠️ 这里**不拉第 1 页**：服务端此刻还没有这一行（要等开轮事务提交），拉回来只会把乐观项挤出可见列表；
   * 列表对齐交给 `markSessionAccepted`，在首轮真的被受理之后做。
   */
  const ensureActiveSession = useCallback(
    (firstMessageText: string): string => {
      if (activeSessionId) return activeSessionId;

      const newId = createClientSessionId();
      const newItem: ConsoleSessionItem = {
        id: newId,
        title: firstMessageText.slice(0, 24),
        mode: 'free',
        totalTokens: 0,
        updatedAt: '刚刚',
        messages: [],
        messagesLoaded: true,
        // 这一行服务端**还没有**（要等第一轮被受理）：侧栏据此画成「未发出（可重试）」，
        // 别点进去拉详情（那是 404）；受理后 `markSessionAccepted` 清掉它
        isUnsent: true,
      };
      setSessions((prev) => [newItem, ...prev]);
      // 新会话是创建时间最新的 ⇒ 属于第 1 页：先本地插最前
      setVisibleIds((prev) => [newId, ...prev.filter((id) => id !== newId)]);
      setSearchQuery('');
      appliedQueryRef.current = ''; // 免得搜索那座 effect 因为「清空」再发一次同样的请求（那会挤掉上面这条）
      setActiveSessionId(newId);
      return newId;
    },
    [activeSessionId],
  );

  /**
   * 首轮**被受理**了（HTTP 200）⇒ 那条占位不再「未发出」，顺带重取第 1 页换成真条目
   *（**只在从「未发出」翻过来时**做，否则每答一轮都把翻到第 3 页的人拽回第 1 页）。
   * ⚠️ 被拒时**不清**它：提问还挂着等重试，服务端那一行由重试的开轮事务建出来。
   */
  const markSessionAccepted = useCallback(
    (sessionId: string) => {
      const wasUnsent = sessions.some((session) => session.id === sessionId && session.isUnsent);
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId && session.isUnsent ? { ...session, isUnsent: false } : session,
        ),
      );
      if (wasUnsent) void loadSessionPage(1, appliedQueryRef.current ?? '');
    },
    [sessions, loadSessionPage],
  );

  // ============ 删除会话 ============
  const openDeleteModal = useCallback(
    (e: React.MouseEvent, session: ConsoleSessionItem) => {
      e.stopPropagation();
      setTargetSession(session);
      setDeleteModalOpen(true);
    },
    [],
  );

  const closeDeleteModal = useCallback(() => {
    setDeleteModalOpen(false);
    setTargetSession(null);
  }, []);

  const deleteSession = useCallback(async () => {
    if (!targetSession) return;
    const sessionId = targetSession.id;

    // 还没被受理的那条占位：服务端没有这一行 ⇒ 删除**只动本地**（发请求只会 404）。
    // 也不重取当前页：服务端一行都没变
    if (targetSession.isUnsent) {
      const remainingIds = visibleIds.filter((id) => id !== sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setVisibleIds(remainingIds);
      if (activeSessionId === sessionId) {
        const nextActiveId = remainingIds[0] || '';
        setActiveSessionId(nextActiveId);
        if (nextActiveId) {
          void loadSessionMessages(nextActiveId);
        }
      }
      closeDeleteModal();
      showToast('已移除未发出的提问');
      return;
    }

    try {
      const res = await fetch(`/api/ask/sessions/${sessionId}`, {
        method: 'DELETE',
      });

      if (res.ok) {
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        // 选中下一条从**当前页剩下的 id** 里取；本页少了一条由下面的重取补齐
        const remainingIds = visibleIds.filter((id) => id !== sessionId);
        setVisibleIds(remainingIds);
        if (activeSessionId === sessionId) {
          const nextActiveId = remainingIds[0] || '';
          setActiveSessionId(nextActiveId);
          if (nextActiveId) {
            void loadSessionMessages(nextActiveId);
          }
        }
        closeDeleteModal();
        showToast('会话已成功删除');
        // 删除会让后面的行整体上移 ⇒ **必须重取当前页**（这是不重不漏的三条客户端纪律之一）
        void loadSessionPage(pageNum, searchQuery);
      } else {
        showToast('删除会话失败，请重试');
      }
    } catch {
      showToast('删除会话网络异常');
    }
  }, [targetSession, visibleIds, activeSessionId, pageNum, searchQuery, loadSessionPage, loadSessionMessages, closeDeleteModal, showToast]);

  // ============ 流式生成控制 ============
  const registerAbortController = useCallback((controller: AbortController) => {
    abortControllerRef.current = controller;
  }, []);

  const stopGenerating = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsGenerating(false);
  }, []);

  // ============ sessions 内消息的原子更新操作 ============
  // 所有 update 都用函数式 setState，避免闭包引用过期

  /** 发送前乐观更新：插入 user 消息 + assistant 占位 */
  const appendMessages = useCallback(
    (sessionId: string, userMsg: ConsoleMessageItem, aiPlaceholder: ConsoleMessageItem) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const isFirst = s.messages.length === 0;
          return {
            ...s,
            title: isFirst ? userMsg.content.slice(0, 24) : s.title,
            updatedAt: '刚刚',
            messages: [...s.messages, userMsg, aiPlaceholder],
          };
        }),
      );
    },
    [],
  );

  /** 撤掉刚乐观插入的消息（P0-5：同一次发送动作重复到达时服务端回 409，这一对不是真实的一轮） */
  const removeMessages = useCallback((sessionId: string, messageIds: string[]) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId ? { ...s, messages: s.messages.filter((m) => !messageIds.includes(m.id)) } : s,
      ),
    );
  }, []);

  /** 流式 delta 增量追加 */
  const appendDelta = useCallback(
    (sessionId: string, messageId: string, delta: string) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          return {
            ...s,
            messages: s.messages.map((m) =>
              m.id === messageId ? { ...m, content: m.content + delta } : m,
            ),
          };
        }),
      );
    },
    [],
  );

  /** 设置 assistant 消息的 usage atom */
  const setMessageAtom = useCallback(
    (sessionId: string, messageId: string, atom: StreamUsageAtom) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          // 累加到会话 totalTokens
          const prevMessage = s.messages.find((m) => m.id === messageId);
          const prevAtom = prevMessage?.role === 'assistant' ? prevMessage.atom : undefined;
          const prevInput = prevAtom?.inputTokens || 0;
          const prevOutput = prevAtom?.outputTokens || 0;
          const newInput = atom.inputTokens || 0;
          const newOutput = atom.outputTokens || 0;
          const deltaTokens = Math.max(0, newInput + newOutput - prevInput - prevOutput);

          return {
            ...s,
            totalTokens: s.totalTokens + deltaTokens,
            messages: s.messages.map((m) =>
              m.id === messageId && m.role === 'assistant' ? { ...m, atom } : m,
            ),
          };
        }),
      );
    },
    [],
  );

  /** 设置 assistant 消息的 model 展示名 */
  const setMessageModel = useCallback(
    (sessionId: string, messageId: string, model: string) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          return {
            ...s,
            messages: s.messages.map((m) =>
              m.id === messageId ? { ...m, model } : m,
            ),
          };
        }),
      );
    },
    [],
  );

  /** 在消息内容末尾追加文本（函数式更新，规避陈旧闭包导致的整段覆盖） */
  const appendMessageContent = useCallback((sessionId: string, messageId: string, suffix: string) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          messages: s.messages.map((m) =>
            m.id === messageId ? { ...m, content: m.content + suffix } : m,
          ),
        };
      }),
    );
  }, []);

  /** 覆盖某条提问的发送态（灰圈 → 淡出 / 红叹号，见 `AskUserSendState`） */
  const setMessageSend = useCallback(
    (sessionId: string, messageId: string, send: AskUserSendState) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          return {
            ...s,
            messages: s.messages.map((m) =>
              m.id === messageId && m.role === 'user' ? { ...m, send } : m,
            ),
          };
        }),
      );
    },
    [],
  );

  // ============ 派生态 ============
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId],
  );

  /** 侧栏要渲染的会话 = 当前页的 id 去 `sessions` 里查（条目常驻 ⇒ 翻页不会清空右侧正在看的对话） */
  const visibleSessions = useMemo(() => {
    const byId: Record<string, ConsoleSessionItem> = {};
    for (const item of sessions) byId[item.id] = item;

    return visibleIds.map((id) => byId[id]).filter((item): item is ConsoleSessionItem => Boolean(item));
  }, [sessions, visibleIds]);

  // assistant 消息 atom 派生态：正向（轮次 1→N）+ 倒序（供费用明细面板最新在上展示）
  const assistantAtoms = useMemo(() => {
    if (!activeSession) return [];
    return activeSession.messages
      .filter((m) => m.role === 'assistant' && m.atom)
      .map((m, index) => ({ ...m, roundNumber: index + 1 }));
  }, [activeSession]);

  const reversedAssistantAtoms = useMemo(
    () => [...assistantAtoms].reverse(),
    [assistantAtoms],
  );

  // ============ 贴底跟随（滚动到底部） ============
  // 触发器用 `activeSession?.messages`：流式 delta 每次都换新数组引用，天然是「来了新内容」的判据。
  // 用户向上翻读期间脱钩，只有自己滚回最底部才恢复跟随 —— 全部逻辑在 useStickToBottom，
  // 与划词弹窗共用同一份实现（两处行为必须一致，否则同一套交互会给出两种手感）。
  const stickToBottom = useStickToBottom({
    resetKey: activeSessionId,
    triggers: [activeSession?.messages, isGenerating],
  });

  return {
    // state
    sessions,
    activeSessionId,
    activeSession,
    visibleSessions,
    pageNum,
    total,
    goToPage,
    assistantAtoms,
    reversedAssistantAtoms,
    isLoadingSessions,
    isLoadingMessages,
    isGenerating,
    quota,
    quotaPercent,
    searchQuery,
    input,
    showCostDetail,
    toast,
    deleteModalOpen,
    targetSession,

    // 贴底跟随（滚动容器 ref / 是否仍在跟随 / 回到底部）
    stickToBottom,

    // actions - 配额
    fetchQuota,
    markExhausted,

    // actions - 会话管理
    selectSession,
    beginNewConversation,
    ensureActiveSession,
    markSessionAccepted,
    loadSessionMessages,
    openDeleteModal,
    closeDeleteModal,
    deleteSession,

    // actions - 流式控制
    registerAbortController,
    stopGenerating,
    setIsGenerating,

    // actions - sessions 内消息原子更新
    appendMessages,
    removeMessages,
    appendDelta,
    setMessageAtom,
    setMessageModel,
    appendMessageContent,
    setMessageSend,

    // utils
    showToast,

    // state setters（让入口文件可以直接操作简单 state）
    setSearchQuery,
    setInput,
    setShowCostDetail,
  };
}
