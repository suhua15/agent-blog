import { NextResponse } from 'next/server';
import { clearSessionCookie, destroySession } from '@/lib/auth';

/** 登出：销毁当前会话并清除 cookie */
export async function POST() {
  await destroySession();
  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response);
  return response;
}
