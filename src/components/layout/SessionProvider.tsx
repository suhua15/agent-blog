'use client';

import { createContext } from 'react';
import type { SessionUser } from '@/types';

/**
 * 登录态上下文（服务端 seed → 客户端消费，中间组件零参与）。
 *
 * 【为什么值来自服务端，而不是客户端拉 /api/auth/me】
 * 客户端首拉期间「加载中」与「未登录」都是 null，弹窗会先渲染一帧 `AskLoginGuide`
 * 再被真实登录态替换（实测：整页加载后第一次打开浮窗，引导卡片在 DOM 里出现过 ~6ms）。
 * 服务端 `getSessionUser()` 直接喂进来，客户端首帧就是确定的答案。
 *
 * 【为什么是上下文，而不是 prop 透传】
 * 真正消费登录态的只有浮窗自己，中间的 `ArticleReader` 等组件不消费它；
 * 用 prop 就得让每一层都加一个只为往下传的字段，新增调用方还得顺着链路改一圈。
 * 走上下文后，中间组件对该字段零感知。
 *
 * 【为什么故意不持有 state】
 * 服务端每次渲染都会把最新会话喂进来：登出走 `router.refresh()`、登录走整页跳转
 * （`LoginForm` 的 `window.location.assign`），两条路径都会让 RSC 重渲染并刷新这里的值。
 * 一旦存进 `useState` 反而会锁住登录前的旧值。
 *
 * 未被 `<SessionProvider>` 包裹时值为 `undefined` —— `useCurrentUser` 会直接抛错，
 * 而不是静默当成「未登录」，避免又退化成闪一下引导卡片。
 */
export const SessionContext = createContext<SessionUser | null | undefined>(undefined);

export default function SessionProvider({
  user,
  children,
}: {
  user: SessionUser | null;
  children: React.ReactNode;
}) {
  return <SessionContext.Provider value={user}>{children}</SessionContext.Provider>;
}
