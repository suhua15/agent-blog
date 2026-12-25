'use client';

import { useContext } from 'react';
import { SessionContext } from '@/components/layout/SessionProvider';
import type { SessionUser } from '@/types';

/**
 * 当前登录会话用户（客户端）。
 *
 * 值由 `<SessionProvider>` 从服务端会话注入：组件内**没有任何请求**，也就没有
 * 「加载中」这一态 —— 这正是它不会先闪一帧 `AskLoginGuide` 的原因。
 * 取舍与「为什么不用 prop 透传」见 `src/components/layout/SessionProvider.tsx`。
 *
 * 只在客户端组件里调用；未挂 `<SessionProvider>` 时抛错，而不是静默返回 null。
 */
export function useCurrentUser(): SessionUser | null {
  const user = useContext(SessionContext);
  if (user === undefined) {
    throw new Error(
      'useCurrentUser 必须在 <SessionProvider> 内使用（登录态由服务端注入，见 src/components/layout/SessionProvider.tsx）',
    );
  }
  return user;
}
