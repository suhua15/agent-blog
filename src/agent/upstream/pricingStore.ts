/**
 * 价目表的配置读写层（**仅服务端**）
 *
 * 与 `pricing.ts` 的分工：
 *   - `pricing.ts`      —— 同构（可被客户端 import）：类型 + 代码基准价 + 纯折算函数
 *   - 本文件             —— 仅服务端：从 `Setting` 表读写价目表配置，并做结构校验
 *   - `pricingFetch.ts` —— 仅服务端：从官方定价页抓取
 *
 * 存储形态：`Setting` 表一行 key-value（value 是 JSON 字符串），与 `budgetSettings.ts` 同一范式。
 *
 * ⚠️ **配置里读出来的东西一律当作不可信**：可能是手工改库、旧版本残留、或写坏的 JSON。
 * 过不了结构校验就整体回退代码基准价并打日志 —— 宁可显示代码里的价，也不能让脏数据进折算。
 */

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import {
  DEFAULT_PRICING_TABLE,
  // 结构校验器在同构层（客户端也要用它校验接口返回值），这里只做转出与使用
  parseAndValidatePricingTable,
  type PricingTable,
} from '@/agent/upstream/pricing';

export { parseAndValidatePricingTable };

/** 数据库操作客户端联合类型（支持单例及事务客户端） */
export type PricingDbClient = Prisma.TransactionClient | typeof prisma;

/** `Setting` 表里的键名 */
export const PRICING_SETTING_KEY = 'ask.modelPricing';

/**
 * 读取当前价目表
 *
 * 配置缺失 / 损坏 → 回退代码基准价（`DEFAULT_PRICING_TABLE`），并打日志说明原因。
 * 这样「后台还没配」和「配置写坏了」都不会让费用显示崩掉。
 */
export async function getPricingTable(client: PricingDbClient = prisma): Promise<PricingTable> {
  const row = await client.setting.findUnique({ where: { key: PRICING_SETTING_KEY } });
  if (!row) {
    // 首次运行：尚未配置过。静默回退即可，不必刷日志。
    return DEFAULT_PRICING_TABLE;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    console.warn('[Ask Pricing] 配置不是合法 JSON，已回退代码基准价', { key: PRICING_SETTING_KEY });
    return DEFAULT_PRICING_TABLE;
  }

  const result = parseAndValidatePricingTable(parsed);
  if (!result.ok) {
    console.warn('[Ask Pricing] 配置结构校验失败，已回退代码基准价', {
      key: PRICING_SETTING_KEY,
      problems: result.problems,
    });
    return DEFAULT_PRICING_TABLE;
  }

  return result.table;
}

/** 整体覆盖保存价目表 */
export async function savePricingTable(
  table: PricingTable,
  client: PricingDbClient = prisma,
): Promise<void> {
  const value = JSON.stringify(table);
  await client.setting.upsert({
    where: { key: PRICING_SETTING_KEY },
    update: { value },
    create: { key: PRICING_SETTING_KEY, value },
  });
  console.log('[Ask Pricing] 价目表已更新', {
    providerCount: table.providers.length,
    providers: table.providers.map((provider) => ({
      key: provider.key,
      origin: provider.origin,
      capturedAt: provider.capturedAt,
      modelCount: Object.keys(provider.models).length,
    })),
  });
}
