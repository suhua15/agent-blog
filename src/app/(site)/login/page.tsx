import { ArrowRight } from 'lucide-react';
import type { Metadata } from 'next';
import AuthCard from '@/components/auth/cards/AuthCard';
import LoginForm from '@/components/auth/forms/LoginForm';

export const metadata: Metadata = {
  title: '登录 — suhua.site',
};

/** next 只允许站内相对路径，防开放重定向 */
function safeNext(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

/** /login 登录页 */
export default async function LoginPage(props: PageProps<'/login'>) {
  const searchParams = await props.searchParams;
  const next = safeNext(searchParams.next);

  return (
    <main className="auth-page">
      <AuthCard
        barLabel="$ ssh suhua.site — 登录"
        title="欢迎回来"
        desc="登录后可进入工作台管理你的博客"
        otherHref="/register"
        otherLabel={
          <>
            还没有账号？去注册 <ArrowRight size={14} strokeWidth={2} />
          </>
        }
      >
        <LoginForm next={next} />
      </AuthCard>
    </main>
  );
}
