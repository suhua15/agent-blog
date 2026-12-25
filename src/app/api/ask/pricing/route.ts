import { NextResponse } from 'next/server';
import { getAdminUser } from '@/lib/auth';
import { getPricingFreshness } from '@/agent/upstream/pricing';
import { getPricingTable } from '@/agent/upstream/pricingStore';

/**
 * GET /api/ask/pricing
 *
 * 把当前价目表下发给客户端（费用面板实时折算要用）。
 *
 * 为什么需要这个接口：价目表存在 `Setting` 表里、由后台维护，
 * 而客户端组件无法直接读数据库。不下发就会出现「面板按代码基准价显示、库里按后台配置落库」
 * 的两套价并用 —— 那种不一致比数字错更难发现。
 *
 * ⚠️ **只给管理员**（2026-10-14 / P0-22 起）：价目表属于内部成本口径，不对外暴露；
 * 消费它的界面（费用明细面板）本来也只有管理员能打开。
 * ⚠️ `no-store`：价格随时可能被后台改，不能让 CDN / 浏览器缓存住。
 */
export async function GET() {
  const user = await getAdminUser();
  if (!user) {
    return NextResponse.json({ error: '无权限' }, { status: 403 });
  }

  try {
    const table = await getPricingTable();
    return NextResponse.json(
      { table, freshness: getPricingFreshness(table) },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    console.error('[API /api/ask/pricing GET] 读取失败:', error);
    return NextResponse.json({ error: '读取价目表失败' }, { status: 500 });
  }
}
