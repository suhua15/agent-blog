import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getSessionUserByToken, SESSION_COOKIE } from '@/lib/auth';

/**
 * 权限守卫（Next 16 中 middleware 已更名为 proxy，nodejs runtime）。
 * /admin/* ：未登录 → 跳 /login?next=；已登录（admin/user）放行进入工作台页面。
 * /api/admin/* ：未登录 → 401；非 admin → 403。
 * 每个管理 API 内部还会二次校验 role，不信任前端/本层。
 */
export async function proxy(request: NextRequest) {
  const user = await getSessionUserByToken(request.cookies.get(SESSION_COOKIE)?.value);
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/api/admin')) {
    if (!user) return NextResponse.json({ ok: false, msg: '未登录' }, { status: 401 });
    if (user.role !== 'admin') return NextResponse.json({ ok: false, msg: '无权限' }, { status: 403 });
    return NextResponse.next();
  }

  if (pathname.startsWith('/admin')) {
    if (!user) {
      const loginUrl = new URL('/login', request.url);
      // 带上查询串：`/admin?menu=myask` 回跳后必须还落在「我的问答」，不能掉回默认菜单
      loginUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
      return NextResponse.redirect(loginUrl);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/admin/:path*', '/api/admin/:path*'],
};
