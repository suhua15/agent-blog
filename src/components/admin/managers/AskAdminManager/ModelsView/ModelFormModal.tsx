'use client';

import { useState } from 'react';
import { Wifi } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import NumberInput from '@/components/ui/NumberInput';
import Spinner from '@/components/ui/Spinner';
import type { ModelItem } from '../types';
import styles from '../index.module.css';

interface ModelFormModalProps {
  open: boolean;
  editingModel: Partial<ModelItem> | null;
  onClose: () => void;
  onChange: (patch: Partial<ModelItem>) => void;
  onConfirm: () => void;
}

export default function ModelFormModal({
  open,
  editingModel,
  onClose,
  onChange,
  onConfirm,
}: ModelFormModalProps) {
  /** 一组「决定连通性」的字段值：任一项变了，旧结果就不再适用（不必手动清） */
  const connectionSignature = [
    editingModel?.id ?? 'new',
    editingModel?.provider ?? '',
    editingModel?.apiModel ?? '',
    editingModel?.baseUrl ?? '',
    editingModel?.apiKey ?? '',
  ].join('\u0000');

  /** 正在测试的那组值；与当前表单一致才显示「测试中」 */
  const [probingSignature, setProbingSignature] = useState<string | null>(null);
  /** 最近一次结果（连同它测的是哪组值） */
  const [probe, setProbe] = useState<{ signature: string; ok: boolean; message: string } | null>(
    null,
  );

  const isProbing = probingSignature === connectionSignature;
  const hasApiKey =
    Boolean(editingModel?.apiKey?.trim()) || Boolean(editingModel?.apiKeyConfigured);
  const canProbe =
    Boolean(editingModel?.apiModel?.trim()) && hasApiKey && !isProbing;
  const visibleProbe = probe && probe.signature === connectionSignature ? probe : null;

  async function handleProbe(): Promise<void> {
    if (!canProbe) return;
    const signature = connectionSignature;
    setProbingSignature(signature);

    try {
      const response = await fetch('/api/admin/ask/models/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingModel?.id,
          provider: editingModel?.provider,
          apiModel: editingModel?.apiModel,
          baseUrl: editingModel?.baseUrl ?? '',
          apiKey: editingModel?.apiKey ?? '',
        }),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.ok) {
        // 上游正文片段只在失败时回传（如 401 的 Authentication Fails、模型名错误的原文）
        const detail =
          typeof data?.detail === 'string' && data.detail.trim()
            ? `（${data.detail.trim().slice(0, 120)}）`
            : '';
        setProbe({
          signature,
          ok: false,
          message: `${data?.msg || data?.message || `测试失败（HTTP ${response.status}）`}${detail}`,
        });
        return;
      }

      setProbe({
        signature,
        ok: true,
        message: `连通正常 · HTTP ${data.httpStatus} · ${data.latencyMs} ms`,
      });
    } catch (error) {
      setProbe({
        signature,
        ok: false,
        message: error instanceof Error ? `请求失败：${error.message}` : '请求失败',
      });
    } finally {
      setProbingSignature((current) => (current === signature ? null : current));
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingModel?.id ? '编辑免费模型配置' : '添加免费模型配置'}
      confirmText="保存配置"
      onConfirm={onConfirm}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className={styles.formGroup}>
          <label className={styles.formLabel}>展示名称 (displayName)</label>
          <input
            type="text"
            className={styles.formInput}
            value={editingModel?.displayName || ''}
            onChange={(event) => onChange({ displayName: event.target.value })}
            placeholder="例如：qwen-plus · 阿里百炼"
          />
        </div>

        <div className={styles.formRow}>
          <div className={styles.formGroup}>
            <label className={styles.formLabel}>API 模型标识 (apiModel)</label>
            <input
              type="text"
              className={styles.formInput}
              value={editingModel?.apiModel || ''}
              onChange={(event) => onChange({ apiModel: event.target.value })}
              placeholder="例如：qwen-plus"
            />
          </div>

          <div className={styles.formGroup}>
            <label className={styles.formLabel}>提供商标识 (provider)</label>
            <input
              type="text"
              className={styles.formInput}
              value={editingModel?.provider || ''}
              onChange={(event) => onChange({ provider: event.target.value })}
              placeholder="例如：dashscope / siliconflow"
            />
          </div>
        </div>

        <div className={styles.formGroup}>
          <label className={styles.formLabel}>模型 Key（加密入库，留空则不修改）</label>
          <input
            type="password"
            autoComplete="off"
            className={styles.formInput}
            value={editingModel?.apiKey || ''}
            onChange={(event) => onChange({ apiKey: event.target.value })}
            placeholder={
              editingModel?.apiKeyMasked
                ? `已存 ${editingModel.apiKeyMasked}，留空即不修改`
                : '例如：sk-xxxxxxxx（保存后界面只显示尾部 4 位）'
            }
          />
        </div>

        <div className={styles.formGroup}>
          <label className={styles.formLabel}>月度 Token 熔断上限</label>
          <NumberInput
            value={editingModel?.monthlyCapTokens || 10000000}
            ariaLabel="月度 Token 熔断上限"
            onChange={(next) =>
              // 清空（NaN）⇒ 回到缺省：这一栏存 NaN 会让保存写坏
              onChange({ monthlyCapTokens: Number.isFinite(next) ? next : 10000000 })
            }
          />
        </div>

        <div className={styles.formGroup}>
          <label className={styles.formLabel}>Base URL（留空则采用对应 Provider 官方默认地址）</label>
          <input
            type="text"
            className={styles.formInput}
            value={editingModel?.baseUrl || ''}
            onChange={(event) => onChange({ baseUrl: event.target.value })}
            placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
          />
        </div>

        <div className={styles.formGroup}>
          <label className={styles.formLabel}>路由优先级权重 (sort，越大越优先)</label>
          <NumberInput
            value={editingModel?.sort || 10}
            ariaLabel="路由优先级权重"
            onChange={(next) => onChange({ sort: Number.isFinite(next) ? next : 10 })}
          />
        </div>

        <div className={styles.connectivityRow}>
          <button
            type="button"
            className={styles.connectivityButton}
            onClick={handleProbe}
            disabled={!canProbe}
            title={
              hasApiKey
                ? '用当前表单里的地址、模型与 Key 打一次上游（只读响应头）'
                : '先填写模型 Key，或先保存已存在的 Key'
            }
          >
            {isProbing ? <Spinner size={12} /> : <Wifi size={13} />}
            {isProbing ? '测试中…' : '测试连通性'}
          </button>
          {visibleProbe && (
            <span
              role="status"
              className={`${styles.connectivityResult} ${
                visibleProbe.ok ? styles.connectivityResultOk : styles.connectivityResultError
              }`}
            >
              {visibleProbe.message}
            </span>
          )}
        </div>
      </div>
    </Modal>
  );
}
