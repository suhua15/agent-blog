import type { Metadata } from 'next';
import AuthCard from '@/components/auth/cards/AuthCard';
import ResetPasswordForm from '@/components/auth/forms/ResetPasswordForm';

export const metadata: Metadata = {
  title: '设置新密码 - suhua.site',
  description: '为您的 suhua.site 账号设置新密码',
};

interface ResetPasswordPageProps {
  searchParams: Promise<{ token?: string }>;
}

export default async function ResetPasswordPage({ searchParams }: ResetPasswordPageProps) {
  const { token = '' } = await searchParams;

  return (
    <main className="auth-page">
      <AuthCard
        barLabel="auth/reset-password"
        title="SET NEW PASSWORD"
        desc="为您的账号设置新的登录密码"
        otherHref="/login"
        otherLabel="记起原密码了？立即登录"
      >
        <ResetPasswordForm token={token} />
      </AuthCard>
    </main>
  );
}
