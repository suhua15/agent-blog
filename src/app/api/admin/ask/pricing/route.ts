import { NextRequest, NextResponse } from 'next/server';
import { getAdminUser } from '@/lib/auth';
import { findProvider, getPricingFreshness } from '@/agent/upstream/pricing';
import {
  getPricingTable,
  savePricingTable,
  parseAndValidatePricingTable,
} from '@/agent/upstream/pricingStore';
import {
  listParserProviderKeys,
  mergeFetchedModels,
  fetchProviderPricing,
  replaceProvider,
} from '@/agent/upstream/pricingFetch';

/**
 * GET /api/admin/ask/pricing
 * 读取当前价目表 + 新鲜度 + **哪些厂商支持自动抓取**（界面据此决定刷新按钮是否可用）
 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问' }, { status: 403 });
  }

  try {
    const table = await getPricingTable();
    return NextResponse.json({
      ok: true,
      table,
      freshness: getPricingFreshness(table),
      parserProviderKeys: listParserProviderKeys(),
    });
  } catch (error) {
    console.error('[API /api/admin/ask/pricing GET] 读取失败:', error);
    return NextResponse.json({ ok: false, msg: '读取价目表失败' }, { status: 500 });
  }
}

/**
 * PUT /api/admin/ask/pricing
 * 手工保存整份价目表（整体覆盖）
 *
 * `origin` 按厂商各自处理：服务端**不会**强制全部写成 manual ——
 * 只有本次确实改动过的厂商才该变成 manual，否则会把「某家是抓来的」这个事实抹掉。
 * 这里保持客户端提交的原值，由界面负责把被编辑的厂商标成 manual。
 */
export async function PUT(request: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ ok: false, msg: '请求体不是合法 JSON' }, { status: 400 });
  }

  const validation = parseAndValidatePricingTable(body);
  if (!validation.ok) {
    return NextResponse.json(
      { ok: false, msg: '价目表结构校验失败', problems: validation.problems },
      { status: 400 },
    );
  }

  try {
    await savePricingTable(validation.table);
    return NextResponse.json({
      ok: true,
      table: validation.table,
      freshness: getPricingFreshness(validation.table),
      parserProviderKeys: listParserProviderKeys(),
    });
  } catch (error) {
    console.error('[API /api/admin/ask/pricing PUT] 保存失败:', error);
    return NextResponse.json({ ok: false, msg: '保存价目表失败' }, { status: 500 });
  }
}

/**
 * POST /api/admin/ask/pricing
 * **按厂商**从该厂商的定价页抓取并刷新价目
 *
 * 请求体：`{ providerKey: string }`
 *
 * 为什么按厂商而不是一次抓全部：各厂商定价页版式毫无共同点，解析器是**一厂商一个**；
 * 而且取价日期也按厂商记（这家今天抓的、那家可能上个月手工填的）。
 *
 * ⚠️ **抓取或校验失败时一律不写库**，把原因、逐条问题与页面原文交回后台 ——
 * 一个静默写错的价目表比没有价目表更糟，所以这里宁可失败并要求人工介入。
 */
export async function POST(request: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const providerKey = typeof body.providerKey === 'string' ? body.providerKey.trim() : '';
  if (!providerKey) {
    return NextResponse.json({ ok: false, msg: '缺少 providerKey' }, { status: 400 });
  }

  const current = await getPricingTable();
  const provider = findProvider(current, providerKey);
  if (!provider) {
    return NextResponse.json({ ok: false, msg: `未知厂商：${providerKey}` }, { status: 404 });
  }

  const fetched = await fetchProviderPricing(provider);
  if (!fetched.ok) {
    console.warn('[API /api/admin/ask/pricing POST] 抓取或校验失败，未写入', {
      providerKey,
      pricePageUrl: provider.pricePageUrl,
      reason: fetched.reason,
      problems: fetched.problems,
    });
    return NextResponse.json(
      {
        ok: false,
        providerKey,
        msg: fetched.reason,
        problems: fetched.problems,
        rawExcerpt: fetched.rawExcerpt,
      },
      { status: 422 },
    );
  }

  try {
    // 只替换这一家：其余厂商的价目与取价日期原样不动
    const updatedProvider = mergeFetchedModels(provider, fetched.scrapedModels);
    const table = replaceProvider(current, updatedProvider);
    await savePricingTable(table);

    console.log('[Ask Pricing] 已刷新厂商价目', {
      providerKey,
      pricePageUrl: provider.pricePageUrl,
      parsedModelKeys: fetched.parsedModelKeys,
      capturedAt: updatedProvider.capturedAt,
    });

    return NextResponse.json({
      ok: true,
      providerKey,
      table,
      freshness: getPricingFreshness(table),
      parserProviderKeys: listParserProviderKeys(),
      parsedModelKeys: fetched.parsedModelKeys,
    });
  } catch (error) {
    console.error('[API /api/admin/ask/pricing POST] 写入失败:', error);
    return NextResponse.json({ ok: false, msg: '刷新成功但写入失败' }, { status: 500 });
  }
}
