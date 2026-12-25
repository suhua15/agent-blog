import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { projectionToMessageItems } from '../../utils/sessionTimeline';
import { appendLiveDelta, settleRunningSteps, upsertLiveStep } from '../liveSteps';
import type { AskAssistantMessageItem, AskMessageItem } from '../types';
import type { TurnStepSnapshot } from '@/agent/stream/frames';
import type { StreamUsageAtom } from '@/agent/prompt/prompt';

interface UseAskMessagesParams {
  /** 会话 ID 变化时自动拉取历史 */
  sessionId?: string;
  /** 是否正在生成回复中（生成中禁止被服务端空列表覆盖） */
  isGenerating?: boolean;
  /**
   * 断言：这条会话是不是由**本组件实例自己新建**的（来自 useAskSession）—— 它会话直接跳过历史拉取
   *
   * 该会话没有历史可补；⚠️ P0-5 起服务端快照是「**半截**」而非「落后」，回灌照样会把本地占位冲掉。
   */
  isSessionCreatedHere?: (targetSessionId: string) => boolean;
}

interface UseAskMessagesReturn {
  messages: AskMessageItem[];
  assistantAtoms: (AskAssistantMessageItem & { roundNumber: number })[];
  reversedAssistantAtoms: (AskAssistantMessageItem & { roundNumber: number })[];
  /** 末尾一条助手消息的 ID（用于光标闪烁判断） */
  lastAssistantId: string | undefined;

  /** 追加一条新消息到末尾 */
  appendMessage: (msg: AskMessageItem) => void;
  /** 直接替换整个消息列表（供会话历史加载使用） */
  setMessages: React.Dispatch<React.SetStateAction<AskMessageItem[]>>;
  /** 给指定 id 的消息追加增量（流式 delta 场景）：正文进 `content`，两路都进该步的 `contentBlocks` */
  appendDelta: (
    id: string,
    delta: string,
    options: { channel: 'text' | 'reasoning'; stepIndex: number },
  ) => void;
  /** 合并一帧步快照（`step` / `tool` 帧）：live 轨迹与刷新后同一形状 */
  upsertStep: (id: string, snapshot: TurnStepSnapshot) => void;
  /** 写 / 清 live 状态行（重试提示） */
  setStatus: (id: string, text: string | null) => void;
  /** 把该条消息上仍挂 `running` 的步统一收口（`done` / `error` / abort 时用） */
  settleSteps: (id: string, status: 'ok' | 'error' | 'aborted') => void;
  /** 覆盖指定消息的 usage atom（流式 usage frame 场景） */
  setAtom: (id: string, atom: StreamUsageAtom) => void;
  /** 覆盖指定消息的 model 展示名（流式 meta frame 场景） */
  setModel: (id: string, model: string) => void;
  /** 在指定消息内容末尾追加文本（函数式更新，规避陈旧闭包导致的整段覆盖） */
  appendToContent: (id: string, suffix: string) => void;
  /**
   * 给某条助手消息写**终局**结果（`'ok'` = 答完；`'aborted'` = 用户主动停止）
   *
   * 不接受 `'interrupted'`：那是「内容没抢救回来」，只有从日志投影读出来时才存在，实时路径产生不了。
   * 也不接受 `'generating'`：生成中是活状态，由 `isGenerating` 表达，不进数据。
   */
  markOutcome: (id: string, outcome: 'ok' | 'aborted') => void;
  /** 根据服务端 done frame 用真实 messageId 替换客户端临时 id，并写入本轮结束原因（P0-10） */
  replaceId: (tempId: string, realId: string, errorCode?: string | null) => void;
  /**
   * 强制重拉当前会话快照：服务端说这一轮**已经落库**、而屏上没有它时用
   *（`duplicate_request` 的「撤 + 回灌」出口）—— 唯一绕过「生成中不许覆盖」守卫的入口。
   */
  reloadMessages: () => void;
}

/** 消息时间显示：本地 `HH:mm`（与实时发送时的写法一致） */
function formatClockTime(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * 管理消息列表的核心 Hook
 *
 * 职责：
 * 1. 监听 sessionId 变化，自动从 /api/ask/sessions/:id 拉取历史消息并渲染
 * 2. 提供流式传输所需的全部原子更新操作（appendDelta / setAtom / setModel 等）
 * 3. 计算派生态：带轮次的 assistantAtoms（正向）和 reversedAssistantAtoms（倒序，供费用明细面板使用）
 *
 * 所有内部 update 方法都用函数式 setState（prev => ...），避免闭包引用过期 messages。
 */
export function useAskMessages({
  sessionId,
  isGenerating = false,
  isSessionCreatedHere,
}: UseAskMessagesParams): UseAskMessagesReturn {
  const [messages, setMessages] = useState<AskMessageItem[]>([]);

  // 使用 ref 追踪最新的 isGenerating，避免异步加载回调中使用陈旧闭包值
  const isGeneratingRef = useRef(isGenerating);
  useEffect(() => {
    isGeneratingRef.current = isGenerating;
  }, [isGenerating]);

  // 记录最近一次已加载历史的会话 ID，避免同一个 session 重复触发覆盖
  const lastLoadedSessionIdRef = useRef<string | undefined | null>(null);

  // 挂载标记：StrictMode 的 mount → cleanup → mount 会先置 false 再置回 true，
  // 所以必须在**挂载时**重新置 true，否则第二次挂载之后所有历史装载都会被丢掉
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * 拉取一次会话快照（消息 + 轨迹）并替换本地列表
   *
   * 「已加载」标记在**同步**的第一行就立起来：会话 ID 副作用靠它判断「这条已经装过」，
   * 因此同一个会话不会发第二份请求去覆盖本地。
   */
  const loadSessionDetail = useCallback(async (sessionId: string, options?: { force?: boolean }) => {
    lastLoadedSessionIdRef.current = sessionId;

    try {
      // 消息与轨迹是**同一次会话快照的两面**，详情端点已一并交付（带花费的投影）：
      // 客户端只做一次纯映射，不再分两个请求、也不再把行形状拆回消息项。
      const sessionRes = await fetch(`/api/ask/sessions/${sessionId}`);
      if (!sessionRes.ok) return;
      const data = await sessionRes.json();
      // 没有投影的轮就不是可展示的会话快照（与从前的 `data.session?.messages` 同一道判断）
      if (!Array.isArray(data.session?.turns) || !mountedRef.current) return;

      const loaded = projectionToMessageItems(
        {
          turns: data.session.turns,
          compactions: Array.isArray(data.session.compactions) ? data.session.compactions : [],
          // 轨迹与提示拉不到不是致命错误：消息照常展示，只是这一轮看不到执行过程
          notices: Array.isArray(data.session.notices) ? data.session.notices : [],
          steps: Array.isArray(data.session.steps) ? data.session.steps : [],
        },
        { formatTime: formatClockTime },
      );

      setMessages((prev) => {
        // 防冲刷守卫 1：生成中绝不可被服务端全量覆盖（`force` = 服务端刚说这一轮已落库，此时以它为准）
        if (isGeneratingRef.current && !options?.force) {
          return prev;
        }

        // 防冲刷守卫 2：如果服务端拉下来是空的，而本地已有消息正在展示，不冲掉
        if (loaded.length === 0 && prev.length > 0) {
          return prev;
        }

        // 没落库的提问在服务端那边**永远没有**（开轮事务整笔回滚）⇒ 装载时把它们接回末尾，
        // 否则刷新恢复出来的那条红叹号会被历史一冲就没
        const unsent = prev.filter((msg) => msg.role === 'user' && msg.send?.state === 'failed');
        return [...loaded, ...unsent];
      });
    } catch (err) {
      console.error('加载会话失败:', err);
    }
  }, []);

  // ============ 会话历史加载 ============
  // 当会话 ID 变化（首次创建或切换历史会话）时，从服务端拉取完整消息列表并替换本地 state
  useEffect(() => {
    // 若会话 ID 为空，不触发加载
    if (!sessionId) {
      lastLoadedSessionIdRef.current = null;
      return;
    }

    // 若当前会话已经加载过，不重复请求覆盖
    if (lastLoadedSessionIdRef.current === sessionId) return;

    // 本组件刚创建的会话：服务端快照此刻是**半截**的（至多已有开轮批，见 P0-5），一旦回灌就会
    // 把本地刚写入的助手占位 / 系统提示冲掉。这类会话本就没有历史可补，直接标记已加载并跳过。
    if (isSessionCreatedHere?.(sessionId)) {
      lastLoadedSessionIdRef.current = sessionId;
      return;
    }

    void loadSessionDetail(sessionId);
  }, [sessionId, isSessionCreatedHere, loadSessionDetail]);

  /**
   * 流式增量追加：正文拼到 `content` 末尾，两路增量都落进对应步的 `contentBlocks`
   * 高频调用（每个上游增量触发一次），但 React setState 批处理后每帧最多渲染一次
   */
  const appendDelta = useCallback(
    (id: string, delta: string, options: { channel: 'text' | 'reasoning'; stepIndex: number }) => {
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== id) return msg;
          if (msg.role !== 'assistant') return msg;
          return {
            ...msg,
            content: options.channel === 'text' ? msg.content + delta : msg.content,
            steps: appendLiveDelta(msg.steps ?? [], { stepIndex: options.stepIndex, channel: options.channel, text: delta }),
            streamStatus: null,
          };
        }),
      );
    },
    [],
  );

  /** 合并一帧步快照（模型步按步号、工具步按 id） */
  const upsertStep = useCallback((id: string, snapshot: TurnStepSnapshot) => {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === id && msg.role === 'assistant'
          ? { ...msg, steps: upsertLiveStep(msg.steps ?? [], snapshot) }
          : msg,
      ),
    );
  }, []);

  /** 写 / 清 live 状态行 */
  const setStatus = useCallback((id: string, text: string | null) => {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === id && msg.role === 'assistant' ? { ...msg, streamStatus: text } : msg)),
    );
  }, []);

  /** 把该条消息上仍挂 `running` 的步统一收口（收尾帧不一定到得齐） */
  const settleSteps = useCallback((id: string, status: 'ok' | 'error' | 'aborted') => {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === id && msg.role === 'assistant'
          ? {
              ...msg,
              streamStatus: null,
              steps: msg.steps ? settleRunningSteps(msg.steps, status, Date.now()) : msg.steps,
            }
          : msg,
      ),
    );
  }, []);

  /**
   * 设置助手消息的 usage atom
   * 流式结束后由 usage frame 或 browser direct 最终回调触发一次
   */
  const setAtom = useCallback((id: string, atom: StreamUsageAtom) => {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === id && msg.role === 'assistant' ? { ...msg, atom } : msg)),
    );
  }, []);

  /**
   * 设置助手消息的 model 展示名
   * 通常在流式开始时由 meta frame 触发（如 "qwen-plus · 阿里百炼"）
   */
  const setModel = useCallback((id: string, model: string) => {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === id && msg.role === 'assistant' ? { ...msg, model } : msg)),
    );
  }, []);

  /**
   * 在指定消息内容末尾追加文本。
   * 必须走函数式更新：调用方（handleSend 的 catch / onError 分支）持有的是「点击那一刻」的
   * messages 闭包快照，其中并不包含本次新 append 的助手占位消息，
   * 若沿用 `messages.find(...).content` 拼字符串，会得到空串并把已流式收到的内容整段抹掉。
   */
  const appendToContent = useCallback((id: string, suffix: string) => {
    setMessages((prev) => prev.map((msg) => (msg.id === id ? { ...msg, content: msg.content + suffix } : msg)));
  }, []);

  /** 给某条助手消息写终局结果（`'ok'` = 答完；`'aborted'` = 用户主动停止），顺带收口未结束的步 */
  const markOutcome = useCallback((id: string, outcome: 'ok' | 'aborted') => {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === id && msg.role === 'assistant'
          ? {
              ...msg,
              outcome,
              streamStatus: null,
              steps: msg.steps ? settleRunningSteps(msg.steps, outcome === 'aborted' ? 'aborted' : 'ok', Date.now()) : msg.steps,
            }
          : msg,
      ),
    );
  }, []);

  /** 强制重拉当前会话快照（`duplicate_request` 的「撤 + 回灌」出口，说明见 `UseAskMessagesReturn`） */
  const reloadMessages = useCallback(() => {
    if (sessionId) void loadSessionDetail(sessionId, { force: true });
  }, [sessionId, loadSessionDetail]);

  /**
   * 用服务端返回的真实 messageId 替换客户端临时 id
   * 客户端先用 `assistant_1` 这种临时 id 占位，服务端 done frame 回来后替换成数据库持久化 id
   *
   * 同时写入本轮结束原因 errorCode（P0-10）—— 它和 messageId 走同一个 done 帧，
   * 合成一步避免两次 setState 造成中间态渲染（先换 id 再标截断会闪一下）。
   */
  const replaceId = useCallback((tempId: string, realId: string, errorCode?: string | null) => {
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === tempId && msg.role === 'assistant'
          ? {
              ...msg,
              id: realId,
              // undefined = 调用方不关心该字段，保持原值；null = 服务端明确表示「本轮正常结束」
              errorCode: errorCode === undefined ? msg.errorCode : errorCode,
            }
          : msg,
      ),
    );
  }, []);

  /** 在消息列表末尾追加一条新消息（发送时同时插入 user 消息和 assistant 占位消息） */
  const appendMessage = useCallback((msg: AskMessageItem) => {
    setMessages((prev) => [...prev, msg]);
  }, []);

  // ============ 派生数据 ============

  /**
   * 带轮次编号的助手消息列表
   * - assistantAtoms：正向（第 1 轮 → 第 N 轮），供额度条底栏展示轮次计数
   * - reversedAssistantAtoms：倒序（最近一轮在前），供 AskCostDetailPanel 费用明细面板按最新在上展示
   * 只收集有 atom 字段的助手消息（即有实际生成记录的轮次）
   */
  const { assistantAtoms, reversedAssistantAtoms } = useMemo(() => {
    const withRound = messages
      .filter(
        (m): m is AskAssistantMessageItem & { atom: StreamUsageAtom } =>
          m.role === 'assistant' && Boolean(m.atom),
      )
      .map((m, idx) => ({ ...m, roundNumber: idx + 1 }));
    return {
      assistantAtoms: withRound,
      reversedAssistantAtoms: [...withRound].reverse(),
    };
  }, [messages]);

  /**
   * 取最后一条助手消息的 id
   * 用于 AskMessageList 判断光标闪烁：当 isGenerating 且 `msg.id === lastAssistantId` 时渲染 caret
   */
  const lastAssistantId = useMemo(() => [...messages].reverse().find((m) => m.role === 'assistant')?.id, [messages]);

  return {
    messages,
    assistantAtoms,
    reversedAssistantAtoms,
    lastAssistantId,
    appendMessage,
    setMessages,
    appendDelta,
    upsertStep,
    setStatus,
    settleSteps,
    setAtom,
    setModel,
    appendToContent,
    markOutcome,
    replaceId,
    reloadMessages,
  };
}
