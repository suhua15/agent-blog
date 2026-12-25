'use client';

import { calculateModelCostMicro, getPricingFreshness } from '@/agent/upstream/pricing';
import type { AgentStepEvent } from '@/agent/events/steps';
import { formatElapsed, measureStepsSpanMs } from '../../utils/answerMetrics';
import { useModelPricing } from '../../hooks/useModelPricing';
import styles from './index.module.css';

export interface AskCostDetailAtom {
  protocol?: string;
  model?: string;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  costCnyMicro?: number;
}

export interface AskCostDetailItem {
  id: string;
  roundNumber: number;
  atom?: AskCostDetailAtom;
  /**
   * 本轮执行轨迹：「耗时」按它的真实起止算
   *
   * ⚠️ 不能退回 `atom.latencyMs` —— 那个字段是**首字延迟**，当耗时会写出不可能的账。
   */
  steps?: readonly AgentStepEvent[];
  /**
   * 本条消息的产生时间（ISO 字符串）
   *
   * ⚠️ 用于「落库费用为 0 时即时重算」这一兜底路径：官方分峰/闲时两档价（差 2 倍），
   * 重算必须按**这条消息当时**的时间判时段，不能用当前时刻。
   * 缺省时退回当前时刻 —— 那会在历史峰/闲时不同时算错，所以调用方应尽量传入。
   */
  createdAt?: string;
}

export interface AskCostDetailPanelProps {
  /** 明细项列表（建议已按展示顺序排序，如倒序） */
  items: AskCostDetailItem[];
  /** 头部标题，默认为 '// 本轮会话花费明细' */
  title?: string;
  /** 轮次数量文本，如不传则显示 '共 X 轮回答' */
  countText?: string;
  /** 空状态文案，默认为 '当前会话暂无生成记录' */
  emptyText?: string;
}

/**
 * 费用明细列表通用面板组件
 * 统一复用【问一问】弹窗与工作台控制台中的样式与交互规范
 */
export default function AskCostDetailPanel({
  items,
  title = '// 本轮会话花费明细',
  countText,
  emptyText = '当前会话暂无生成记录',
}: AskCostDetailPanelProps) {
  const displayCount = countText || `共 ${items.length} 轮回答`;

  // 价目表来自后台配置（经只读接口下发，全局只拉一次）。
  // ⚠️ 不能用代码里的 DEFAULT_PRICING_TABLE —— 那会出现「面板按一套价显示、库里按另一套价落库」。
  const pricingTable = useModelPricing();

  // 价格是硬编码快照，官方会调价 —— 如实告知「这份基准价是哪天的」，
  // 过期时给出警示，而不是让一个可能已过期数月的数字看起来像实时账单。
  const freshness = getPricingFreshness(pricingTable);
  const pricingHint = freshness.isStale
    ? `按主流大模型官方公开基准价格折算。⚠️ 基准价取自 ${freshness.capturedAt}，已过 ${freshness.ageDays} 天，估算偏差可能较大；核对入口 ${freshness.pricePageUrl}；实际以服务商月结账单为准`
    : `按主流大模型官方公开基准价格折算（基准价取自 ${freshness.capturedAt}；实际以服务商月结账单为准）`;

  return (
    <div className={styles.costDetailPanel}>
      <div className={styles.costDetailHeader}>
        <span className={styles.costDetailTitle}>{title}</span>
        <span className={styles.costDetailCount}>{displayCount}</span>
      </div>

      {items.length === 0 ? (
        <div className={styles.costDetailEmpty}>{emptyText}</div>
      ) : (
        <div className={styles.costTableWrapper}>
          <table className={styles.costTable}>
            <thead>
              <tr>
                <th>轮次</th>
                <th>耗时</th>
                <th>协议</th>
                <th>模型</th>
                <th title="实收 = max(0, 输入 − 缓存命中) + 输出；含命中的输入总量更大，所以两者不相等。">
                  输入（含缓存命中） / 缓存命中
                </th>
                <th>出 Token</th>
                <th title={pricingHint}>
                  参考花费 (估算)
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const atom = item.atom;
                const inTok = atom?.inputTokens || 0;
                const outTok = atom?.outputTokens || 0;
                const cachedTok = atom?.cachedTokens || 0;
                // 真实墙钟（第一步开始 → 最后一步结束）；轨迹缺失就写「—」，不拿首字延迟冒充
                const elapsedMs = measureStepsSpanMs(item.steps);

                // 优先使用已落库费用，若历史落库为 0 则通过模型单价字典即时折算
                let finalMicro = atom?.costCnyMicro ?? 0;
                let isKnownModel = true;

                if (finalMicro === 0 && (inTok > 0 || outTok > 0)) {
                  // ⚠️ 用这条消息**自己**的时间判峰/闲时（官方两档价差 2 倍）；
                  //    缺失时才退回当前时刻 —— 那会在历史峰/闲时不同时算错。
                  const calc = calculateModelCostMicro(
                    atom?.model,
                    inTok,
                    outTok,
                    cachedTok,
                    item.createdAt ? new Date(item.createdAt) : new Date(),
                    pricingTable,
                  );
                  finalMicro = calc.costCnyMicro ?? 0;
                  isKnownModel = calc.isKnown;
                }

                return (
                  <tr key={item.id}>
                    <td>#{item.roundNumber}</td>
                    <td>{elapsedMs === null ? '—' : formatElapsed(elapsedMs)}</td>
                    <td>{atom?.protocol || 'stream'}</td>
                    <td>{atom?.model || 'deepseek-chat'}</td>
                    <td>
                      <span className={styles.inputTokensVal}>{inTok.toLocaleString()}</span>
                      <span className={styles.cachedTokensDivider}> / </span>
                      <span className={styles.cachedTokensVal}>{cachedTok.toLocaleString()}</span>
                    </td>
                    <td>{outTok.toLocaleString()}</td>
                    <td className={styles.costHighlight}>
                      {!isKnownModel ? (
                        <span title="未在公开模型基准价库收录，仅统计 Token 吞吐">—</span>
                      ) : finalMicro === 0 ? (
                        '¥0.0000'
                      ) : (
                        `≈ ¥${(finalMicro / 1000000).toFixed(4)}`
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
