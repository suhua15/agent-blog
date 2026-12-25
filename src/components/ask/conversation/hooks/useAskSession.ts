import { useCallback, useRef } from 'react';
import { createClientSessionId } from '../services/streamServerTurn';

interface UseAskSessionParams {
  /** 会话 ID（受控）；undefined 表示本次对话尚未开始，等首次发送时铸一个 */
  sessionId?: string;
  /** 会话身份铸好后的回调：必须把新 ID 回传给父组件，它才是会话 ID 的唯一来源 */
  onSessionCreated: (createdSessionId: string) => void;
}

interface UseAskSessionReturn {
  /**
   * 取/铸会话身份：受控 ID 已存在则直接用它，否则**客户端铸一个 UUID**（M8 起身份由客户端先有，
   * 服务端在开轮事务里随建行落库）。
   * ⚠️ **不发请求**：额度 / 上界 / 归属的权威判定都在那一轮的开轮事务里，被拒会从流式入口回来（429 / 500）。
   */
  ensureSession: () => { sessionId: string };
  /**
   * 断言：某条会话是不是**本组件实例自己铸的**（消费方 `useAskMessages` 据此跳过历史拉取）。
   * 用途：刚铸的会话在**第一轮提交之前**服务端一条事件都没有，此刻拉历史回灌会把本地刚追加的提问与助手占位冲掉。
   * ⚠️ 从「历史问答」点回来的会话（受控 ID）绝不登记为「自铸」：它的历史必须照常装载。
   */
  isSessionCreatedHere: (targetSessionId: string) => boolean;
}

/**
 * 只管两件**从 prop 推不出来**的事，仅此而已：
 * - 铸身份：首次发送时铸一个 UUID，并把 ID 经 `onSessionCreated` 回传父组件
 * - 来源断言：某条会话是不是本实例自己铸的（决定要不要跳过历史回灌）
 *
 * 【会话 ID 为什么不在这里】
 * 会话 ID 的唯一来源是父组件（受控），本 hook **不回显它**。从前那个
 * `currentSessionId: propSessionId` 的直通字段，正是「一个值三个名字」的源头：
 * 它让下游以为存在一份「hook 内部的当前值」，而实际永远是 prop 本身。
 * 下游一律直接用 prop（`useAskMessages` / `useContextUsage` / `useStickToBottom`）。
 *
 * 不变量：hook 内部只保存**「自铸会话」的 ID 标记**，不保存会话 ID 本体，
 * 因此不存在「内部残留上一次会话 ID」这类问题。
 * **一次对话一条会话**：弹窗打开就是一条新对话，关掉即结束；旧对话从「历史问答」点回来。
 *
 * 【为什么不再管章节摘录】那个机制已删除（2026-10-11）：正文一律由模型用 `read_current_article_section` 按需读。
 */
export function useAskSession({ sessionId, onSessionCreated }: UseAskSessionParams): UseAskSessionReturn {
  /**
   * 本实例自铸会话的 ID 标记；只由 `isSessionCreatedHere` 读写，不对外暴露。
   * ⚠️ 一轮被拒时**不清**它：那条提问还挂在屏上等着重试（失败态 + 同一个请求键），
   * 身份得跟着它；服务端那一行由重试那一刻的开轮事务建出来。
   */
  const selfCreatedSessionIdRef = useRef<string | undefined>(undefined);

  const ensureSession = useCallback((): { sessionId: string } => {
    // 受控 ID 已经在了：用户从「历史问答」点回来的一条会话 → 直接用它（它的历史由
    // `useAskMessages` 的会话 ID 副作用装载，见那里的「已加载」标记）
    if (sessionId) return { sessionId };

    const createdSessionId = createClientSessionId();

    // 先登记再回调：回调会让父组件更新 sessionId 并触发 useAskMessages 的加载副作用，
    // 加载副作用里靠 `isSessionCreatedHere` 判断「该会话是我自己刚铸的」——
    // 刚铸的会话没有历史可补，回灌会冲掉刚追加的提问与助手占位
    selfCreatedSessionIdRef.current = createdSessionId;
    onSessionCreated(createdSessionId);

    return { sessionId: createdSessionId };
  }, [sessionId, onSessionCreated]);

  /**
   * 只回答「这条是不是我铸的」，不交出 ref 本身：下游要的是判断结论，不是标记存在哪。
   * 恒稳定（判据来自 ref，不随渲染变化），可安全进依赖数组。
   */
  const isSessionCreatedHere = useCallback(
    (targetSessionId: string) => selfCreatedSessionIdRef.current === targetSessionId,
    [],
  );

  return { ensureSession, isSessionCreatedHere };
}
