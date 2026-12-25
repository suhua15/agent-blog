import { ArrowRight } from 'lucide-react';
import type { Metadata } from 'next';
import AuthCard from '@/components/auth/cards/AuthCard';
import RegisterForm from '@/components/auth/forms/RegisterForm';

export const metadata: Metadata = {
  title: '注册 — suhua.site',
};

/** next 只允许站内相对路径，防开放重定向 */
function safeNext(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

/** /register 注册页 */
export default async function RegisterPage(props: PageProps<'/register'>) {
  const searchParams = await props.searchParams;
  const next = safeNext(searchParams.next);

  return (
    <main className="auth-page">
      <AuthCard
        barLabel="$ suhua.site/signup — 注册"
        title="创建账号"
        desc="注册一个普通用户，登录后即可访问工作台"
        otherHref="/login"
        otherLabel={
          <>
            已有账号？去登录 <ArrowRight size={14} strokeWidth={2} />
          </>
        }
      >
        <RegisterForm next={next} />
      </AuthCard>
    </main>
  );
}
