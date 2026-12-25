import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import AdminShell from '@/components/admin/AdminShell';
import SessionProvider from '@/components/layout/SessionProvider';
import { getSessionUser } from '@/lib/auth';

export const metadata: Metadata = {
  title: '工作台 — suhua.site',
};

export default async function AdminPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect('/login?next=/admin');
  }

  // 会话在这里读一次：AdminShell 用它渲身份，SessionProvider 供后台各管理模块
  // （如「我的评论」）按 `useCurrentUser()` 取用，模块自己不再打 /api/auth/me。
  return (
    <SessionProvider user={user}>
      <Suspense fallback={<LoadingShell />}>
        <AdminShell user={user} />
      </Suspense>
    </SessionProvider>
  );
}

function LoadingShell() {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        color: 'var(--muted)',
        fontFamily: 'var(--mono)',
        fontSize: '13px',
      }}
    >
      工作台加载中…
    </div>
  );
}
