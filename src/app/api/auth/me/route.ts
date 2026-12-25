import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';

/** GET /api/auth/me → 当前会话用户（未登录返回 { user: null }） */
// bugfix: 未登录直接返回null了，而不是{user: null}
export async function GET() {
  const user = await getSessionUser();
  return NextResponse.json({ user });
}
