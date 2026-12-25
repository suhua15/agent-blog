'use client';

import { useEffect, useState } from 'react';
import {
  DEFAULT_PRICING_TABLE,
  parseAndValidatePricingTable,
  type PricingTable,
} from '@/agent/upstream/pricing';

/**
 * 价目表的客户端取用（缓存 + Hook）
 *
 * 【为什么需要它】
 * 价目表由后台维护、存在 `Setting` 表里，客户端组件读不到数据库，
 * 必须经 `GET /api/ask/pricing` 下发。若客户端继续用代码里的 `DEFAULT_PRICING_TABLE`，
 * 就会出现「**面板按一套价显示、库里按另一套价落库**」—— 那种不一致比数字错更难发现。
 *
 * 【缓存策略】
 * 模块级缓存 + 在途请求去重：一次页面生命周期只拉一次，
 * 多个组件（费用面板等）共享同一份，不会各拉各的。
 * 失败时**不缓存**（返回代码基准价），下次调用会重试 —— 瞬时网络故障可以自愈。
 *
 * ⚠️ 拿到的数据一律过结构校验：网络返回是不可信的，结构不对就回退代码基准价。
 */

let cachedTable: PricingTable | null = null;
let inflightRequest: Promise<PricingTable> | null = null;

/**
 * 取当前价目表（非 Hook 版本）
 *
 * 供**非组件**的客户端代码使用：它不能调 Hook，但同样需要正确的价目表来折算费用。
 */
export function getModelPricingTable(): Promise<PricingTable> {
  if (cachedTable) return Promise.resolve(cachedTable);
  if (inflightRequest) return inflightRequest;

  inflightRequest = (async () => {
    try {
      const response = await fetch('/api/ask/pricing', { cache: 'no-store' });
      if (!response.ok) {
        // 未登录 / 服务端异常：静默回退代码基准价，不打扰用户
        return DEFAULT_PRICING_TABLE;
      }

      const payload: unknown = await response.json();
      const rawTable = (payload as { table?: unknown } | null)?.table;

      const parsed = parseAndValidatePricingTable(rawTable);
      if (!parsed.ok) {
        console.warn('[Ask Pricing] 接口返回的价目表结构非法，已回退代码基准价', parsed.problems);
        return DEFAULT_PRICING_TABLE;
      }

      cachedTable = parsed.table;
      return parsed.table;
    } catch (error) {
      console.warn('[Ask Pricing] 拉取价目表失败，已回退代码基准价', error);
      return DEFAULT_PRICING_TABLE;
    } finally {
      inflightRequest = null;
    }
  })();

  return inflightRequest;
}

/**
 * 取当前价目表（Hook 版本）
 *
 * 首帧先返回代码基准价（同步可得，避免闪烁），拉到配置后再切到真实价目表。
 */
export function useModelPricing(): PricingTable {
  const [table, setTable] = useState<PricingTable>(cachedTable ?? DEFAULT_PRICING_TABLE);

  useEffect(() => {
    let alive = true;
    void getModelPricingTable().then((loaded) => {
      // 组件已卸载就别 setState（避免 React 警告）
      if (alive && loaded !== table) setTable(loaded);
    });
    return () => {
      alive = false;
    };
    // 只在挂载时拉一次：价目表在页面生命周期内不会变，且缓存已保证全局只拉一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return table;
}
