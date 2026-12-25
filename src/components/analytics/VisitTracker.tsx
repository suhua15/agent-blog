'use client';
// 前台访问追踪（beacon）：每次页面导航上报一次 PV 到 /api/visits，供后台仪表盘真实统计。
// 用 ref 记录上一次 pathname，去重连续相同路径——避免开发环境 React StrictMode 的双计数；
// 代价是同一页「刷新」不再重复记一次（可接受）。fire-and-forget，静默失败，无任何 UI。
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

export default function VisitTracker() {
  const pathname = usePathname();
  const lastPath = useRef<string>('');

  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    fetch('/api/visits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: pathname }),
      keepalive: true,
    }).catch(() => {
      /* 静默失败，不影响浏览 */
    });
  }, [pathname]);

  return null;
}
