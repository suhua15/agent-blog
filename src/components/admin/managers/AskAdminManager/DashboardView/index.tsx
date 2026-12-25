'use client';

import { Bot, Coins, Layers, Loader2, Zap } from 'lucide-react';
import AskAccessCard from './AskAccessCard';
import type { DashboardStats, ModelItem, TrendItem } from '../types';
import styles from '../index.module.css';

interface DashboardViewProps {
  stats: DashboardStats | null;
  trend: TrendItem[];
  models: ModelItem[];
  loading: boolean;
  onManageModels: () => void;
}

export default function DashboardView({
  stats,
  trend,
  models,
  loading,
  onManageModels,
}: DashboardViewProps) {
  if (loading) {
    return (
      <div className={styles.loading}>
        <Loader2 size={16} className="animate-spin" />
        <span>正在计算大盘数据...</span>
      </div>
    );
  }

  return (
    <>
      {/* 4 张核心 KPI 统计卡 */}
      <div className={styles.statGrid}>
        <div className={styles.statCard}>
          <div className={styles.statCardTop}>
            <span className={styles.statLabel}>总问答会话数</span>
            <Bot size={16} className={styles.statIcon} />
          </div>
          <div className={styles.statNum}>{stats?.totalSessions.toLocaleString() || 0}</div>
          <div className={styles.statDelta}>
            免费 {stats?.modeDistribution.free} · 存量 {stats?.modeDistribution.own} · 混合{' '}
            {stats?.modeDistribution.mixed}
          </div>
        </div>

        <div className={styles.statCard}>
          <div className={styles.statCardTop}>
            <span className={styles.statLabel}>累计消息轮次</span>
            <Zap size={16} className={styles.statIcon} />
          </div>
          <div className={styles.statNum}>{stats?.totalMessages.toLocaleString() || 0}</div>
          <div className={styles.statDelta}>活跃提问用户：{stats?.activeUsersCount || 0} 人</div>
        </div>

        <div className={styles.statCard}>
          <div className={styles.statCardTop}>
            <span className={styles.statLabel}>全量 Token 吞吐</span>
            <Coins size={16} className={styles.statIcon} />
          </div>
          <div className={styles.statNum}>{stats?.totalTokens.toLocaleString() || 0}</div>
          <div className={styles.statDelta}>包含上下行权威 Token 统计（含缓存命中，非额度实收）</div>
        </div>

        <div className={styles.statCard}>
          <div className={styles.statCardTop}>
            <span className={styles.statLabel}>累计折算成本</span>
            <Coins size={16} className={styles.statIcon} />
          </div>
          <div className={styles.statNum}>
            ≈ ¥{((stats?.totalCostCnyMicro || 0) / 1000000).toFixed(4)}
          </div>
          <div className={styles.statDelta}>按官方基准价格核算</div>
        </div>
      </div>

      <AskAccessCard />

      <div className={styles.dashRow}>
        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <span className={styles.panelTitle}>
              <Zap size={15} /> 近 7 天问答调用量走势
            </span>
          </div>
          <div className={styles.trendChart}>
            {trend.map((item) => {
              const maxCount = Math.max(...trend.map((entry) => entry.count), 1);
              const heightPercent = Math.max(8, Math.round((item.count / maxCount) * 100));
              return (
                <div key={item.date} className={styles.trendCol}>
                  <span className={styles.trendVal}>{item.count}</span>
                  <div
                    className={styles.trendBar}
                    style={{ height: `${heightPercent}%` }}
                    title={`${item.date}: ${item.count} 轮回答, ${item.tokens.toLocaleString()} tokens`}
                  />
                  <span className={styles.trendDate}>{item.date}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <span className={styles.panelTitle}>
              <Layers size={15} /> 免费模型池月度用量
            </span>
            <button type="button" className={styles.panelAction} onClick={onManageModels}>
              管理模型 ❯
            </button>
          </div>

          <div className={styles.modelCapList}>
            {models.length === 0 ? (
              <div className={styles.loading}>暂无模型配置</div>
            ) : (
              models.map((model) => (
                <div key={model.id} className={styles.modelCapItem}>
                  <div className={styles.modelCapHeader}>
                    <span className={styles.modelCapName}>{model.displayName}</span>
                    <span className={styles.modelCapStatus}>
                      {model.usagePercent >= 90 ? (
                        <span className={styles.badgeDanger}>已近熔断 ({model.usagePercent}%)</span>
                      ) : (
                        <span>{model.usagePercent}%</span>
                      )}
                      <span>
                        {model.monthlyUsedTokens.toLocaleString()} /{' '}
                        {model.monthlyCapTokens.toLocaleString()}
                      </span>
                    </span>
                  </div>
                  <div className={styles.modelCapTrack}>
                    <div
                      className={`${styles.modelCapFill} ${
                        model.usagePercent >= 90 ? styles.modelCapFillWarning : ''
                      }`}
                      style={{ width: `${model.usagePercent}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </>
  );
}
