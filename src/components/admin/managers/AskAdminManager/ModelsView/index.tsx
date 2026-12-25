'use client';

import { useState } from 'react';
import {
  Edit2,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { ModelItem } from '../types';
import styles from '../index.module.css';

interface ModelsViewProps {
  models: ModelItem[];
  loading: boolean;
  onAdd: () => void;
  onToggleEnabled: (model: ModelItem) => Promise<void>;
  onResetUsage: (modelId: string) => void;
  onEdit: (model: ModelItem) => void;
  onDelete: (modelId: string) => void;
}

export default function ModelsView({
  models,
  loading,
  onAdd,
  onToggleEnabled,
  onResetUsage,
  onEdit,
  onDelete,
}: ModelsViewProps) {
  /** 正在切换的模型 id：只锁对应行，避免连点产生并发 PATCH */
  const [pendingModelIds, setPendingModelIds] = useState<ReadonlySet<string>>(new Set());

  async function handleToggleEnabled(model: ModelItem): Promise<void> {
    if (pendingModelIds.has(model.id)) return;
    setPendingModelIds((current) => new Set(current).add(model.id));
    try {
      await onToggleEnabled(model);
    } finally {
      setPendingModelIds((current) => {
        const next = new Set(current);
        next.delete(model.id);
        return next;
      });
    }
  }

  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <span className={styles.panelTitle}>
          <Layers size={16} /> 免费模型路由与熔断池
        </span>
        <button type="button" className={styles.primaryButton} onClick={onAdd}>
          <Plus size={14} />
          <span>添加模型</span>
        </button>
      </div>

      <div className={styles.tableWrapper}>
        <table className={styles.dataTable}>
          <thead>
            <tr>
              <th>启用状态</th>
              <th>展示名称</th>
              <th>API 模型标识</th>
              <th>服务商 / 环境变量</th>
              <th>月度容量消耗</th>
              <th>排序权重</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className={styles.loading}>
                  <Loader2 size={16} className="animate-spin" /> 加载模型中...
                </td>
              </tr>
            ) : models.length === 0 ? (
              <tr>
                <td colSpan={7} className={styles.loading}>暂无模型，点击上方添加</td>
              </tr>
            ) : (
              models.map((model) => (
                <tr key={model.id}>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={model.enabled}
                      aria-label={`${model.displayName} 的启用状态`}
                      className={styles.enableSwitch}
                      onClick={() => handleToggleEnabled(model)}
                      disabled={pendingModelIds.has(model.id)}
                      title={model.enabled ? '点击停用该模型' : '点击启用该模型'}
                    >
                      <span className={styles.enableSwitchTrack} aria-hidden="true" />
                      <span className={styles.enableSwitchLabel}>
                        {pendingModelIds.has(model.id)
                          ? '切换中…'
                          : model.enabled
                            ? '启用中'
                            : '已停用'}
                      </span>
                    </button>
                  </td>
                  <td>
                    <b>{model.displayName}</b>
                  </td>
                  <td>
                    <code>{model.apiModel}</code>
                  </td>
                  <td>
                    <span className={styles.badgeMuted}>{model.provider}</span>
                    <span
                      style={{
                        marginLeft: 6,
                        fontSize: 11,
                        color: model.apiKeyConfigured ? 'var(--success)' : 'var(--danger)',
                      }}
                    >
                      [{model.apiKeyMasked ?? '未配置 Key'}]
                    </span>
                  </td>
                  <td>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        minWidth: 140,
                      }}
                    >
                      <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                        {model.monthlyUsedTokens.toLocaleString()} /{' '}
                        {model.monthlyCapTokens.toLocaleString()} ({model.usagePercent}%)
                      </span>
                      <div className={styles.modelCapTrack}>
                        <div
                          className={styles.modelCapFill}
                          style={{ width: `${model.usagePercent}%` }}
                        />
                      </div>
                    </div>
                  </td>
                  <td>{model.sort}</td>
                  <td>
                    <div className={styles.actionGroup}>
                      <button
                        type="button"
                        className={styles.iconActionBtn}
                        onClick={() => onResetUsage(model.id)}
                        title="重置月度用量为 0"
                      >
                        <RotateCcw size={13} />
                      </button>
                      <button
                        type="button"
                        className={styles.iconActionBtn}
                        onClick={() => onEdit(model)}
                        title="编辑模型配置"
                      >
                        <Edit2 size={13} />
                      </button>
                      <button
                        type="button"
                        className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                        onClick={() => onDelete(model.id)}
                        title="删除模型"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
