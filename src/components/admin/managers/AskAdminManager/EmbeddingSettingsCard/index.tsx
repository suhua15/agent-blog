'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCw,
  Save,
} from 'lucide-react';
import Modal from '@/components/ui/Modal';
import NumberInput from '@/components/ui/NumberInput';
import Select from '@/components/ui/Select';
import {
  DEFAULT_EMBEDDING_BASE_URL,
  EMBEDDING_MODEL_DIMENSIONS,
  isEmbeddingModel,
} from '@/agent/rag/embedding/modelCatalog';
import styles from './index.module.css';

const ENDPOINT = '/api/admin/ask/embedding';
const CHECK_ENDPOINT = `${ENDPOINT}/check`;

interface EmbeddingConfigView {
  enabled: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  dimensions: number;
  minVectorSimilarity: number;
  vectorWeight: number;
  keywordWeight: number;
  mmrRelevanceWeight: number;
  mmrDiversityWeight: number;
  apiKeyConfigured: boolean;
  apiKeyMasked: string | null;
  updatedAt: number;
}

interface EmbeddingStatus {
  publishedArticles: number;
  chunks: number;
  vectorizedChunks: number;
  missingVectors: number;
  staleArticles: number;
}

interface EmbeddingProviderHealthView {
  reason: 'key_invalid' | 'rate_limited' | null;
  blockedUntil: number;
}

interface ReindexJobView {
  phase: 'idle' | 'reindexing' | 'embedding' | 'embedding-skipped' | 'done' | 'failed';
  totalArticles: number;
  processedArticles: number;
  totalChunks: number;
  processedChunks: number;
  embeddedChunks: number;
  failedChunks: number;
  startedAt: number | null;
  finishedAt: number | null;
}

interface EmbeddingResponse {
  ok: boolean;
  msg?: string;
  config?: EmbeddingConfigView;
  requiresFullReindex?: boolean;
  status?: EmbeddingStatus;
  job?: ReindexJobView;
  providerHealth?: EmbeddingProviderHealthView;
  latencyMs?: number;
  vectorLength?: number;
}

interface Feedback {
  kind: 'ok' | 'error';
  text: string;
}

/** 管理后台的 embedding 配置卡：填 Key、选模型/维度、测连通，并显示索引缺口。 */
export default function EmbeddingSettingsCard() {
  const [config, setConfig] = useState<EmbeddingConfigView | null>(null);
  const [status, setStatus] = useState<EmbeddingStatus | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [reindexConfirmOpen, setReindexConfirmOpen] = useState(false);
  const [job, setJob] = useState<ReindexJobView | null>(null);
  const [providerHealth, setProviderHealth] = useState<EmbeddingProviderHealthView | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const apply = useCallback((data: EmbeddingResponse) => {
    if (!data.ok || !data.config) return;
    setConfig(data.config);
    if (data.status) setStatus(data.status);
    if (data.job) setJob(data.job);
    if (data.providerHealth) setProviderHealth(data.providerHealth);
  }, []);

  const reload = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const response = await fetch(ENDPOINT);
        const data = (await response.json()) as EmbeddingResponse;
        if (!data.ok) {
          setFeedback({ kind: 'error', text: data.msg ?? '读取配置失败' });
          return;
        }
        apply(data);
        if (!silent) setFeedback({ kind: 'ok', text: '状态已刷新' });
      } catch {
        setFeedback({ kind: 'error', text: '网络异常，刷新状态失败' });
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [apply],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const response = await fetch(ENDPOINT).catch(() => null);
      if (cancelled || !response) {
        if (!cancelled) {
          setFeedback({ kind: 'error', text: '网络异常，读取配置失败' });
          setLoading(false);
        }
        return;
      }
      const data = (await response.json()) as EmbeddingResponse;
      if (cancelled) return;
      if (!data.ok) setFeedback({ kind: 'error', text: data.msg ?? '读取配置失败' });
      else apply(data);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [apply]);

  useEffect(() => {
    if (job?.phase !== 'reindexing' && job?.phase !== 'embedding') return;
    const timer = window.setInterval(() => {
      void reload(true);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [job?.phase, reload]);

  const update = (patch: Partial<EmbeddingConfigView>) => {
    setConfig((current) => (current === null ? current : { ...current, ...patch }));
  };

  const modelOptions = Object.keys(EMBEDDING_MODEL_DIMENSIONS).map((value) => ({
    value,
    label: value,
  }));
  const dimensions =
    config !== null && isEmbeddingModel(config.model)
      ? EMBEDDING_MODEL_DIMENSIONS[config.model]
      : [];
  const dimensionOptions = dimensions.map((value) => ({ value: String(value), label: String(value) }));

  const handleModelChange = (value: string) => {
    if (!isEmbeddingModel(value)) return;
    const allowed = EMBEDDING_MODEL_DIMENSIONS[value];
    const nextDimensions = allowed.includes(config?.dimensions ?? -1) ? config?.dimensions : allowed[0];
    update({ model: value, dimensions: nextDimensions ?? allowed[0] });
  };

  const handleSave = async () => {
    if (!config) return;
    const unitValues = [
      config.minVectorSimilarity,
      config.vectorWeight,
      config.keywordWeight,
      config.mmrRelevanceWeight,
      config.mmrDiversityWeight,
    ];
    if (unitValues.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
      setFeedback({ kind: 'error', text: '阈值与权重必须在 0~1 之间' });
      return;
    }
    if (config.vectorWeight + config.keywordWeight <= 0 || config.mmrRelevanceWeight + config.mmrDiversityWeight <= 0) {
      setFeedback({ kind: 'error', text: '每组权重不能同时为 0' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const response = await fetch(ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: config.enabled,
          provider: config.provider,
          baseUrl: config.baseUrl,
          model: config.model,
          dimensions: config.dimensions,
          minVectorSimilarity: config.minVectorSimilarity,
          vectorWeight: config.vectorWeight,
          keywordWeight: config.keywordWeight,
          mmrRelevanceWeight: config.mmrRelevanceWeight,
          mmrDiversityWeight: config.mmrDiversityWeight,
          apiKey,
        }),
      });
      const data = (await response.json()) as EmbeddingResponse;
      if (!data.ok) {
        setFeedback({ kind: 'error', text: data.msg ?? '保存失败' });
        return;
      }
      apply(data);
      setApiKey('');
      setFeedback({
        kind: 'ok',
        text: data.requiresFullReindex
          ? '配置已保存；模型或维度已变，请点「重建索引」'
          : '配置已保存',
      });
    } catch {
      setFeedback({ kind: 'error', text: '网络异常，配置未保存' });
    } finally {
      setSaving(false);
    }
  };

  const handleReindex = async () => {
    setReindexing(true);
    setFeedback(null);
    try {
      const response = await fetch(`${ENDPOINT}/reindex`, { method: 'POST' });
      const data = (await response.json()) as EmbeddingResponse;
      if (!data.ok) {
        setFeedback({ kind: 'error', text: data.msg ?? '提交重建失败' });
        return;
      }
      await reload(true);
      setFeedback({ kind: 'ok', text: '已提交后台重建，进度会自动刷新' });
    } catch {
      setFeedback({ kind: 'error', text: '网络异常，重建未提交' });
    } finally {
      setReindexing(false);
      setReindexConfirmOpen(false);
    }
  };

  const handleCheck = async () => {
    setChecking(true);
    setFeedback(null);
    try {
      const response = await fetch(CHECK_ENDPOINT, { method: 'POST' });
      const data = (await response.json()) as EmbeddingResponse;
      if (!data.ok) {
        setFeedback({ kind: 'error', text: data.msg ?? '连接测试失败' });
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `连接正常 · ${data.latencyMs ?? 0}ms · ${data.vectorLength ?? 0} 维`,
      });
    } catch {
      setFeedback({ kind: 'error', text: '网络异常，连接测试失败' });
    } finally {
      setChecking(false);
    }
  };

  if (loading) {
    return (
      <div className={styles.loading}>
        <Loader2 size={16} className="animate-spin" />
        <span>正在读取检索配置…</span>
      </div>
    );
  }

  if (!config) {
    return (
      <div className={styles.card}>
        <div className={styles.messageError}>
          <AlertCircle size={14} /> {feedback?.text ?? '配置不可用'}
        </div>
        <button type="button" className={styles.ghostButton} onClick={() => void reload()}>
          重试
        </button>
      </div>
    );
  }

  const jobRunning = job?.phase === 'reindexing' || job?.phase === 'embedding';
  const isEmbeddingProgress = job?.phase === 'embedding' || (job?.phase === 'failed' && job.totalChunks > 0);
  const progressTotal = isEmbeddingProgress ? job.totalChunks : (job?.totalArticles ?? 0);
  const progressDone = isEmbeddingProgress ? job.processedChunks : (job?.processedArticles ?? 0);
  const progressPercent =
    job?.phase === 'done' || job?.phase === 'embedding-skipped'
      ? 100
      : progressTotal > 0
        ? Math.min(100, Math.round((progressDone / progressTotal) * 100))
        : 0;
  const progressLabel =
    job?.phase === 'reindexing'
      ? '重建文章中'
      : job?.phase === 'embedding'
        ? '补齐向量中'
        : job?.phase === 'embedding-skipped'
          ? '未启用语义检索，已跳过向量化'
          : job?.phase === 'done'
            ? '重建完成'
            : job?.phase === 'failed'
              ? '重建失败'
              : null;

  return (
    <div className={styles.card}>
      <div className={styles.head}>
        <div>
          <div className={styles.title}>
            <Database size={15} /> 站内检索 · 向量通道
          </div>
          <div className={styles.subtitle}>
            用 DashScope embedding 补语义召回；未启用时检索只走 FTS5 关键词。
          </div>
        </div>
        <label className={styles.toggleRow}>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => update({ enabled: event.target.checked })}
          />
          <span>启用语义检索</span>
        </label>
      </div>

      <div className={styles.formGrid}>
        <div className={styles.field}>
          <label className={styles.label}>服务商</label>
          <input className={styles.input} value={config.provider} readOnly />
        </div>

        <div className={styles.field}>
          <label className={styles.label}>模型</label>
          <Select
            options={modelOptions}
            value={config.model}
            onChange={handleModelChange}
            ariaLabel="embedding 模型"
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label}>维度</label>
          <Select
            options={dimensionOptions}
            value={String(config.dimensions)}
            onChange={(value) => update({ dimensions: Number(value) })}
            ariaLabel="embedding 维度"
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label}>向量阈值</label>
          <NumberInput
            value={config.minVectorSimilarity}
            onChange={(value) => update({ minVectorSimilarity: value })}
            allowDecimal
            step={0.05}
            ariaLabel="向量相似度阈值"
          />
          <div className={styles.hint}>原始余弦低于该值的命中不进入融合，范围 0~1。</div>
        </div>

        <div className={styles.field}>
          <label className={styles.label}>融合权重（向量 / 关键词）</label>
          <div className={styles.weightPair}>
            <NumberInput
              value={config.vectorWeight}
              onChange={(value) => update({ vectorWeight: value })}
              allowDecimal
              step={0.05}
              ariaLabel="向量融合权重"
            />
            <NumberInput
              value={config.keywordWeight}
              onChange={(value) => update({ keywordWeight: value })}
              allowDecimal
              step={0.05}
              ariaLabel="关键词融合权重"
            />
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label}>MMR 权重（相关度 / 多样性）</label>
          <div className={styles.weightPair}>
            <NumberInput
              value={config.mmrRelevanceWeight}
              onChange={(value) => update({ mmrRelevanceWeight: value })}
              allowDecimal
              step={0.05}
              ariaLabel="MMR 相关度权重"
            />
            <NumberInput
              value={config.mmrDiversityWeight}
              onChange={(value) => update({ mmrDiversityWeight: value })}
              allowDecimal
              step={0.05}
              ariaLabel="MMR 多样性权重"
            />
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label}>Base URL</label>
          <input
            className={styles.input}
            value={config.baseUrl}
            onChange={(event) => update({ baseUrl: event.target.value })}
            placeholder={DEFAULT_EMBEDDING_BASE_URL}
          />
        </div>

        <div className={`${styles.field} ${styles.keyField}`}>
          <label className={styles.label}>
            <KeyRound size={12} /> API Key
          </label>
          <input
            className={styles.input}
            type="password"
            autoComplete="new-password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={
              config.apiKeyMasked
                ? `已存 ${config.apiKeyMasked}，留空不修改`
                : config.apiKeyConfigured
                  ? 'Key 已存但无法解密，重新填写'
                  : '填写 DashScope API Key'
            }
          />
          <div className={styles.hint}>Key 加密入库，接口只回掩码，不回明文。</div>
        </div>
      </div>

      {status ? (
        <div className={styles.statusGrid}>
          <div className={styles.statusItem}>
            <span className={styles.statusLabel}>已发布文章</span>
            <span className={styles.statusValue}>{status.publishedArticles}</span>
          </div>
          <div className={styles.statusItem}>
            <span className={styles.statusLabel}>块</span>
            <span className={styles.statusValue}>{status.chunks}</span>
          </div>
          <div className={styles.statusItem}>
            <span className={styles.statusLabel}>已向量化</span>
            <span className={styles.statusValue}>{status.vectorizedChunks}</span>
          </div>
          <div className={styles.statusItem}>
            <span className={styles.statusLabel}>待向量化</span>
            <span className={styles.statusValue}>{status.missingVectors}</span>
          </div>
          <div className={styles.statusItem}>
            <span
              className={styles.statusLabel}
              title="只统计没有块/FTS 索引指纹的已发布文章，不含待向量化"
            >
              待建块索引文章
            </span>
            <span className={styles.statusValue}>{status.staleArticles}</span>
          </div>
        </div>
      ) : null}

      {providerHealth?.reason ? (
        <div className={styles.messageError}>
          <AlertCircle size={14} />
          语义通道冷却中（{providerHealth.reason === 'key_invalid' ? 'Key 无效' : '请求限流'}），恢复前检索仅走关键词。
        </div>
      ) : null}

      {progressLabel ? (
        <div className={styles.progressBlock}>
          <div className={styles.progressHead}>
            <span>{progressLabel}</span>
            <span className={styles.progressMeta}>
              {isEmbeddingProgress
                ? `${progressDone} / ${progressTotal} 块`
                : `${progressDone} / ${progressTotal} 篇`}
            </span>
          </div>
          <div className={styles.progressTrack}>
            <div className={styles.progressBar} style={{ width: `${progressPercent}%` }} />
          </div>
          {isEmbeddingProgress ? (
            <div className={styles.progressMeta}>
              已写入向量 {job.embeddedChunks} 块，失败 {job.failedChunks} 块
            </div>
          ) : null}
        </div>
      ) : null}

      {feedback ? (
        <div className={feedback.kind === 'ok' ? styles.messageOk : styles.messageError}>
          {feedback.kind === 'ok' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
          {feedback.text}
        </div>
      ) : null}

      <div className={styles.actions}>
        <button type="button" className={styles.ghostButton} onClick={() => void reload()} disabled={refreshing}>
          {refreshing ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          <span>刷新状态</span>
        </button>
        <button
          type="button"
          className={styles.ghostButton}
          onClick={handleCheck}
          disabled={checking}
          title="使用已保存的配置测试连接"
        >
          {checking ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />}
          <span>测试连接</span>
        </button>
        <button
          type="button"
          className={styles.ghostButton}
          onClick={() => setReindexConfirmOpen(true)}
          disabled={reindexing || jobRunning}
        >
          {reindexing || jobRunning ? <Loader2 size={13} className="animate-spin" /> : <RotateCw size={13} />}
          <span>{jobRunning ? '重建中' : '重建索引'}</span>
        </button>
        <button type="button" className={styles.primaryButton} onClick={handleSave} disabled={saving}>
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          <span>保存配置</span>
        </button>
      </div>

      <div className={styles.footer}>
        测试连接使用已保存配置；重建索引会处理全部已发布文章并补齐缺失向量；CLI 仍可用于运维。
      </div>

      <Modal
        open={reindexConfirmOpen}
        onClose={() => {
          if (!reindexing) setReindexConfirmOpen(false);
        }}
        title="重建索引"
        confirmText="开始重建"
        loading={reindexing}
        onConfirm={handleReindex}
      >
        <Modal.Description>
          将处理全部已发布文章，并补齐缺失向量。重建在后台执行，完成后点「刷新状态」查看结果。
        </Modal.Description>
        <Modal.Hint>已有重建任务在运行时，再次提交会被拒绝。</Modal.Hint>
      </Modal>
    </div>
  );
}
