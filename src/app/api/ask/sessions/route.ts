import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { listUserSessions } from '@/agent/session/listSessions';

/**
 * GET /api/ask/sessions
 * 列出当前登录用户的问答会话（**按创建时间倒序**、按页码取）
 * Query: ?q=&pageNum=&pageSize=&articleId= —— 搜索与分页都在服务端（分页后本地过滤会静默搜不到旧会话）
 * 响应：`{ sessions, pageNum, pageSize, total, totalPages }`
 *
 * ⚠️ 这个路径**没有 POST**（M8 合一删掉）：会话行由**开轮事务**建，身份由客户端先铸。
 * ⚠️ 过滤键是 `articleId`（不收 slug —— 那是对外的页面地址，唯一但可变，只在 URL 里用）。
 */
export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const pageNumText = params.get('pageNum');
  const pageSizeText = params.get('pageSize');

  try {
    const page = await listUserSessions({
      userId: user.id,
      articleId: params.get('articleId'),
      query: params.get('q'),
      pageNum: pageNumText === null ? undefined : Number(pageNumText),
      pageSize: pageSizeText === null ? undefined : Number(pageSizeText),
    });

    return NextResponse.json(page);
  } catch (error) {
    console.error('[API /api/ask/sessions GET] 查询会话失败:', error);
    return NextResponse.json({ error: '获取会话列表失败' }, { status: 500 });
  }
}
