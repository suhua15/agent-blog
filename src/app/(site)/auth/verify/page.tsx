import type { Metadata } from 'next';
import VerifyClient from '@/components/auth/VerifyClient';

export const metadata: Metadata = {
  title: '激活账号 - suhua.site',
  description: '验证邮箱并激活 suhua.site 账号',
};

interface VerifyPageProps {
  searchParams: Promise<{ token?: string }>;
}

export default async function VerifyPage({ searchParams }: VerifyPageProps) {
  const { token = '' } = await searchParams;

  return <VerifyClient token={token} />;
}
