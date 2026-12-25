import { getSessionUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import Footer from '@/components/layout/Footer';
import SessionProvider from '@/components/layout/SessionProvider';
import Topbar from '@/components/layout/Topbar';
import VisitTracker from '@/components/analytics/VisitTracker';

export default async function SiteLayout({ children }: LayoutProps<'/'>) {
  // 本路由组内会话只读这一次：顶栏用它渲导航显隐，SessionProvider 用它喂客户端浮窗。
  // 项目存在性一并查：没有项目时顶栏不显示「项目」入口（首页区块同理由 page 判空）。
  const [user, firstProject] = await Promise.all([
    getSessionUser(),
    prisma.project.findFirst({ select: { id: true } }),
  ]);

  return (
    <SessionProvider user={user}>
      <Topbar user={user} showProjects={firstProject !== null} />
      {children}
      <Footer />
      {/* 公开页访问统计 beacon（后台 /admin 不在此路由组，不会计 PV） */}
      <VisitTracker />
    </SessionProvider>
  );
}
