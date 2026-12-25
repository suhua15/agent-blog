import { NextRequest, NextResponse } from 'next/server';
import { getAdminUser } from '@/lib/auth';
import { estimateFixedOverheadTokens } from '@/agent/context/fixedOverhead';
import { AGENT_TOOL_ENTRIES } from '@/agent/tool';
import {
  DEFAULT_FREE_BUDGET_CONFIG,
  parseAndValidateFreeBudgetPayload,
  readFreeBudgetConfig,
  saveFreeBudgetConfig,
  toFreeBudgetPayload,
} from '@/agent/quota/budgetSettings';
import { DEFAULT_PREVIEW_ASSUMPTIONS, deriveBudgetPreview } from '@/agent/quota/budgetPreview';

/** 预览要的固定开销（系统提示词 + 工具声明）：与圆环同一份算法，只是这里没有会话（无「当前文章」标题） */
function previewFixedOverhead(adminId: string): number {
  const { systemPromptTokens, toolTokens } = estimateFixedOverheadTokens({
    delimiterSeed: adminId,
    toolEntries: AGENT_TOOL_ENTRIES,
  });
  return systemPromptTokens + toolTokens;
}

/**
 * GET /api/admin/ask-budget
 * 读「当前生效的额度配置」+「代码缺省」+「一份派生预览」（按缺省假设）——
 * 后台据此显示现在生效的是什么，以及它大概等于能聊多少轮。
 */
export async function GET() {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限访问' }, { status: 403 });
  }

  try {
    const config = await readFreeBudgetConfig();
    const fixedOverheadTokens = previewFixedOverhead(admin.id);
    return NextResponse.json({
      ok: true,
      config: toFreeBudgetPayload(config),
      defaults: toFreeBudgetPayload(DEFAULT_FREE_BUDGET_CONFIG),
      // 固定开销随配置一起下发：面板现算预览时不必自己猜（与圆环同源）
      fixedOverheadTokens,
      preview: deriveBudgetPreview({ ...config, fixedOverheadTokens }, DEFAULT_PREVIEW_ASSUMPTIONS),
    });
  } catch (error) {
    console.error('[API /api/admin/ask-budget GET] 读取失败:', error);
    return NextResponse.json({ ok: false, msg: '读取额度配置失败' }, { status: 500 });
  }
}

/**
 * PUT /api/admin/ask-budget
 * **整份覆盖**保存（校验 → 写 `Setting` → 留痕），返回落库后的配置与预览，界面照它刷新。
 * ⚠️ 改的是**往后**：老用户本周期额度是行内快照，改这里不动他们（要动得走运维的批量调整，M6）。
 */
export async function PUT(request: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ ok: false, msg: '无权限操作' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const validation = parseAndValidateFreeBudgetPayload(body);
  if (!validation.ok) {
    return NextResponse.json(
      { ok: false, msg: '额度配置校验失败', problems: validation.problems },
      { status: 400 },
    );
  }

  try {
    await saveFreeBudgetConfig(validation.config, admin);
    const fixedOverheadTokens = previewFixedOverhead(admin.id);
    return NextResponse.json({
      ok: true,
      config: toFreeBudgetPayload(validation.config),
      defaults: toFreeBudgetPayload(DEFAULT_FREE_BUDGET_CONFIG),
      fixedOverheadTokens,
      preview: deriveBudgetPreview(
        { ...validation.config, fixedOverheadTokens },
        DEFAULT_PREVIEW_ASSUMPTIONS,
      ),
    });
  } catch (error) {
    console.error('[API /api/admin/ask-budget PUT] 保存失败:', error);
    return NextResponse.json({ ok: false, msg: '保存额度配置失败' }, { status: 500 });
  }
}
