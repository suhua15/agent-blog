import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth';

/**
 * /ask 记录控制台路由入口
 * 未登录引导登录；已登录无缝进入工作台的「我的问答」控制台
 */
export default async function AskPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent('/admin?menu=myask')}`);
  }

  redirect('/admin?menu=myask');
}
