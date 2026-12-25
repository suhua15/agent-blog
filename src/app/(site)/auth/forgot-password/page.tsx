import type { Metadata } from 'next';
import AuthCard from '@/components/auth/cards/AuthCard';
import ForgotPasswordForm from '@/components/auth/forms/ForgotPasswordForm';

export const metadata: Metadata = {
  title: '忘记密码 - suhua.site',
  description: '通过验证邮箱找回并重置 suhua.site 账户密码',
};

export default function ForgotPasswordPage() {
  return (
    <main className="auth-page">
      <AuthCard
        barLabel="auth/forgot-password"
        title="RESET PASSWORD"
        desc="输入您的注册邮箱以接收重置密码链接"
        otherHref="/login"
        otherLabel="想起密码了？立即登录"
      >
        <ForgotPasswordForm />
      </AuthCard>
    </main>
  );
}
