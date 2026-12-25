'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Coins,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import {
  getProviderFreshness,
  type PeriodPricing,
  type PricingOrigin,
  type PricingProvider,
  type PricingTable,
} from '@/agent/upstream/pricing';
import NumberInput from '@/components/ui/NumberInput';
import styles from './index.module.css';

/** 主流大模型价格维护（后台「问答看板」第 4 个 tab）：按厂商分块，抓取日期与失败原文也按厂商隔离。 */

interface PricingApiResponse {
  ok: boolean;
  msg?: string;
  table?: PricingTable;
  freshness?: { displayName: string; capturedAt: string; ageDays: number; isStale: boolean };
  parserProviderKeys?: string[];
  providerKey?: string;
  parsedModelKeys?: string[];
  problems?: string[];
  rawExcerpt?: string;
}

interface RefreshFailure {
  providerKey: string;
  providerName: string;
  reason: string;
  problems: string[];
  rawExcerpt: string;
}

const ORIGIN_LABELS: Record<PricingOrigin, string> = {
  'code-default': '代码内置基准价',
  'official-fetch': '官方页抓取',
  manual: '后台手工维护',
};

const PERIODS: Array<{ key: 'offPeak' | 'peak'; label: string }> = [
  { key: 'offPeak', label: '空闲时段' },
  { key: 'peak', label: '高峰时段' },
];

const PRICE_COLUMNS: Array<{ key: keyof PeriodPricing; label: string }> = [
  { key: 'cachedPricePerMillion', label: '缓存命中' },
  { key: 'inputPricePerMillion', label: '缓存未命中' },
  { key: 'outputPricePerMillion', label: '输出' },
];

/** 本地日期（yyyy-mm-dd），用作「取价日期」默认值 */
function todayLocal(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export default function AskPricingManager() {
  const [table, setTable] = useState<PricingTable | null>(null);
  const [parserProviderKeys, setParserProviderKeys] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  /** 正在进行的操作：'save' 或 `refresh:${providerKey}` */
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [refreshFailure, setRefreshFailure] = useState<RefreshFailure | null>(null);
  /** 各厂商是否展开 */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** 各厂商「新增模型」输入框的当前内容 */
  const [newModelKey, setNewModelKey] = useState<Record<string, string>>({});

  // 初次加载：在 effect 内定义 async 函数再调用；直接调用会触发 react-hooks/set-state-in-effect 误判。
  useEffect(() => {
    let isCancelled = false;

    async function loadInitial() {
      try {
        const response = await fetch('/api/admin/ask/pricing', { cache: 'no-store' });
        const payload = (await response.json()) as PricingApiResponse;
        if (isCancelled) return;
        if (!payload.ok || !payload.table) {
          setNotice({ kind: 'error', text: payload.msg ?? '读取价目表失败' });
          return;
        }
        setTable(payload.table);
        setParserProviderKeys(payload.parserProviderKeys ?? []);
        // 默认展开所有厂商：这是价格维护页，没有折叠起来不看的理由
        setExpanded(
          Object.fromEntries(payload.table.providers.map((provider) => [provider.key, true])),
        );
      } catch (error) {
        if (!isCancelled) {
          setNotice({ kind: 'error', text: `读取价目表异常：${String(error)}` });
        }
      } finally {
        if (!isCancelled) setLoading(false);
      }
    }

    loadInitial();

    return () => {
      isCancelled = true;
    };
  }, []);

  /** 局部更新某个厂商（顺带把它的来源标成「后台手工维护」） */
  const patchProvider = (
    providerKey: string,
    updater: (provider: PricingProvider) => PricingProvider,
  ) => {
    setTable((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        providers: prev.providers.map((provider) =>
          provider.key === providerKey
            ? { ...updater(provider), origin: 'manual' as PricingOrigin }
            : provider,
        ),
      };
    });
  };

  /** 从某厂商的定价页刷新 */
  const handleRefresh = async (provider: PricingProvider) => {
    setBusy(`refresh:${provider.key}`);
    setNotice(null);
    setRefreshFailure(null);
    try {
      const response = await fetch('/api/admin/ask/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerKey: provider.key }),
      });
      const payload = (await response.json()) as PricingApiResponse;
      if (!payload.ok) {
        // ⚠️ 失败时服务端**没有写库**，这里只是把细节摊开给人工处理
        setRefreshFailure({
          providerKey: provider.key,
          providerName: provider.displayName,
          reason: payload.msg ?? '刷新失败',
          problems: payload.problems ?? [],
          rawExcerpt: payload.rawExcerpt ?? '',
        });
        return;
      }
      setTable(payload.table ?? null);
      setParserProviderKeys(payload.parserProviderKeys ?? []);
      setNotice({
        kind: 'ok',
        text: `「${provider.displayName}」已刷新（解析到 ${(payload.parsedModelKeys ?? []).join('、') || '—'}）；官网页未列的模型保持原值`,
      });
    } catch (error) {
      setNotice({ kind: 'error', text: `刷新异常：${String(error)}` });
    } finally {
      setBusy(null);
    }
  };

  /** 手工保存整份价目表 */
  const handleSave = async () => {
    if (!table) return;
    setBusy('save');
    setNotice(null);
    try {
      const response = await fetch('/api/admin/ask/pricing', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(table),
      });
      const payload = (await response.json()) as PricingApiResponse;
      if (!payload.ok) {
        const detail = payload.problems?.length ? `：${payload.problems.join('；')}` : '';
        setNotice({ kind: 'error', text: `${payload.msg ?? '保存失败'}${detail}` });
        return;
      }
      setTable(payload.table ?? null);
      setNotice({ kind: 'ok', text: '已保存。新价目表立即对落库与费用展示生效。' });
    } catch (error) {
      setNotice({ kind: 'error', text: `保存异常：${String(error)}` });
    } finally {
      setBusy(null);
    }
  };

  /** 改某个模型的单价（值已由 `NumberInput` 解析好：空 = NaN） */
  const updatePrice = (
    providerKey: string,
    modelKey: string,
    period: 'offPeak' | 'peak',
    field: keyof PeriodPricing,
    value: number,
  ) => {
    patchProvider(providerKey, (provider) => {
      const tier = provider.models[modelKey];
      if (!tier) return provider;
      return {
        ...provider,
        models: {
          ...provider.models,
          [modelKey]: { ...tier, [period]: { ...tier[period], [field]: value } },
        },
      };
    });
  };

  /** 改模型展示名 */
  const updateModelName = (providerKey: string, modelKey: string, name: string) => {
    patchProvider(providerKey, (provider) => {
      const tier = provider.models[modelKey];
      if (!tier) return provider;
      return {
        ...provider,
        models: { ...provider.models, [modelKey]: { ...tier, name } },
      };
    });
  };

  /** 新增一个模型（键由输入框给出，价格初始为 0，随后自行填写） */
  const addModel = (providerKey: string) => {
    const rawKey = (newModelKey[providerKey] ?? '').trim();
    if (!rawKey) {
      setNotice({ kind: 'error', text: '请先填写模型代号（如 deepseek-v4-pro）' });
      return;
    }
    patchProvider(providerKey, (provider) => {
      if (provider.models[rawKey]) return provider; // 已存在就不覆盖
      const zero: PeriodPricing = {
        inputPricePerMillion: 0,
        outputPricePerMillion: 0,
        cachedPricePerMillion: 0,
      };
      return {
        ...provider,
        models: { ...provider.models, [rawKey]: { name: rawKey, offPeak: { ...zero }, peak: { ...zero } } },
      };
    });
    setNewModelKey((prev) => ({ ...prev, [providerKey]: '' }));
    setNotice({
      kind: 'ok',
      text: `已添加 ${rawKey}（价格初始为 0）—— 请填写单价后点「保存」`,
    });
  };

  /** 删除一个模型 */
  const removeModel = (providerKey: string, modelKey: string) => {
    patchProvider(providerKey, (provider) => {
      const nextModels = { ...provider.models };
      delete nextModels[modelKey];
      return { ...provider, models: nextModels };
    });
  };

  if (loading) {
    return (
      <div className={styles.loading}>
        <Loader2 size={16} className="animate-spin" />
        <span>正在读取价目表...</span>
      </div>
    );
  }

  if (!table) {
    return (
      <div className={styles.panel}>
        <div className={styles.noticeError}>{notice?.text ?? '价目表不可用'}</div>
      </div>
    );
  }

  return (
    <div className={styles.panel}>
      {/* ===== 顶栏：保存 + 全局提示 ===== */}
      <div className={styles.toolbar}>
        <div className={styles.metaBlock}>
          <div className={styles.metaLine}>
            <Coins size={14} />
            <span className={styles.metaValue}>共 {table.providers.length} 个厂商</span>
            <span className={styles.metaHint}>
              收录的模型只有在「模型代号」与上游返回的 model 字段匹配上时才会被计价，未匹配到的显示「—」
            </span>
          </div>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={handleSave}
            disabled={busy !== null}
          >
            {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            <span>保存全部</span>
          </button>
        </div>
      </div>

      {notice ? (
        <div className={notice.kind === 'ok' ? styles.noticeOk : styles.noticeError}>
          {notice.kind === 'ok' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
          <span>{notice.text}</span>
        </div>
      ) : null}

      {/* ===== 刷新失败详情：原因 + 逐条问题 + 页面原文 ===== */}
      {refreshFailure ? (
        <div className={styles.failureBox}>
          <div className={styles.failureTitle}>
            <AlertTriangle size={14} />
            <span>
              「{refreshFailure.providerName}」{refreshFailure.reason}
            </span>
          </div>
          <div className={styles.failureHint}>
            已拒绝写入（该厂商原有价目未被改动）。可对照下面的页面原文手工修正后点「保存全部」。
          </div>
          {refreshFailure.problems.length > 0 ? (
            <ul className={styles.failureProblems}>
              {refreshFailure.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : null}
          {refreshFailure.rawExcerpt ? (
            <pre className={styles.failureRaw}>{refreshFailure.rawExcerpt}</pre>
          ) : null}
        </div>
      ) : null}

      {/* ===== 各厂商分块 ===== */}
      {table.providers.map((provider) => {
        const isExpanded = expanded[provider.key] !== false;
        const providerFreshness = getProviderFreshness(provider, table.reviewIntervalDays);
        const supportsAutoFetch = parserProviderKeys.includes(provider.key);
        const modelKeys = Object.keys(provider.models);

        return (
          <div key={provider.key} className={styles.providerCard}>
            {/* 厂商头：名称 / 来源 / 展开开关 */}
            <div className={styles.providerHeader}>
              <button
                type="button"
                className={styles.expandButton}
                onClick={() =>
                  setExpanded((prev) => ({ ...prev, [provider.key]: !isExpanded }))
                }
                aria-expanded={isExpanded}
                aria-label={isExpanded ? '收起' : '展开'}
              >
                {/* 用同一个图标旋转，而不是换图标 —— 换图标做不了过渡动画 */}
                <ChevronRight
                  size={15}
                  className={`${styles.chevron} ${isExpanded ? styles.chevronExpanded : ''}`}
                />
              </button>

              <span className={styles.providerName}>{provider.displayName}</span>
              <code className={styles.providerKey}>{provider.key}</code>
              <span className={styles.originBadge}>{ORIGIN_LABELS[provider.origin]}</span>
              <span className={styles.modelCount}>{modelKeys.length} 个模型</span>

              {providerFreshness.isStale ? (
                <span className={styles.staleInline}>
                  <AlertTriangle size={12} />
                  取价已过 {providerFreshness.ageDays} 天
                </span>
              ) : null}

              <div className={styles.providerActions}>
                {provider.pricePageUrl ? (
                  <a
                    className={styles.metaLink}
                    href={provider.pricePageUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={12} />
                    核对入口
                  </a>
                ) : null}
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => handleRefresh(provider)}
                  disabled={busy !== null || !supportsAutoFetch || !provider.pricePageUrl.trim()}
                  title={
                    supportsAutoFetch
                      ? provider.pricePageUrl.trim()
                        ? '按下面的价目页面地址刷新本厂商价目'
                        : '请先填写价目页面地址'
                      : '该厂商尚未注册抓取解析器，暂不支持自动抓取'
                  }
                >
                  {busy === `refresh:${provider.key}` ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                  <span>刷新本厂商</span>
                </button>
              </div>
            </div>

            {/* 折叠动画容器：折叠时**仍保持挂载**，只把行高收到 0fr ——
                卸载就没法做折叠动画了。`inert` 让折叠内容不可聚焦，
                否则键盘 Tab 会跑进看不见的输入框里。 */}
            <div className={styles.collapsible} data-expanded={isExpanded ? 'true' : undefined}>
              <div className={styles.collapsibleInner} inert={!isExpanded}>
                <div className={styles.providerBody}>
                    {/* 该厂商的价目页地址与取价元信息 */}
                    <div className={styles.providerMeta}>
                      {/* 抓取目标与人工核对入口是同一个页面，所以只留一个输入框 ——
                          拆成两个框只会让人把同一个地址填两遍，还会填歪。 */}
                      <div className={styles.fieldRow}>
                        <label className={styles.fieldLabel}>价目页面地址</label>
                        <input
                          type="url"
                          className={styles.urlInput}
                          value={provider.pricePageUrl}
                          onChange={(event) =>
                            patchProvider(provider.key, (item) => ({
                              ...item,
                              pricePageUrl: event.target.value,
                            }))
                          }
                          placeholder="该厂商公开价目页的地址"
                          spellCheck={false}
                        />
                      </div>
                      <div className={styles.urlHint}>
                        有解析器的厂商按此地址自动抓取；没有解析器的厂商只把它当「核对入口」链接用。
                        留空则既不抓取、也不显示核对入口。
                      </div>

                      <div className={styles.fieldRow}>
                        <label className={styles.fieldLabel}>取价日期</label>
                        <input
                          type="date"
                          className={styles.dateInput}
                          value={provider.capturedAt || todayLocal()}
                          onChange={(event) =>
                            patchProvider(provider.key, (item) => ({
                              ...item,
                              capturedAt: event.target.value,
                            }))
                          }
                        />
                        <span className={styles.metaHint}>
                          改动价格后请一并更新 —— 费用面板据此提示「基准价是否已过期」
                        </span>
                      </div>

                      {!supportsAutoFetch ? (
                        <div className={styles.providerNotice}>
                          <AlertTriangle size={13} />
                          <span>
                            该厂商<strong>尚未注册抓取解析器</strong>（各厂商定价页版式不同，需单独适配），
                            因此「刷新本厂商」不可用 —— 请手工维护其价目；上面的价目页面地址仍然可用，
                            点「核对入口」即可打开官网价目页对照。
                          </span>
                        </div>
                      ) : null}
                    </div>

                    {/* 该厂商的模型价目 */}
                    {modelKeys.length === 0 ? (
                      <div className={styles.emptyModels}>该厂商下还没有模型，可在下方添加</div>
                    ) : (
                      <div className={styles.tableWrapper}>
                        <table className={styles.priceTable}>
                          <thead>
                            <tr>
                              <th>模型</th>
                              <th>时段</th>
                              {PRICE_COLUMNS.map((column) => (
                                <th key={column.key}>
                                  {column.label}
                                  <span className={styles.unitHint}>元 / 百万 token</span>
                                </th>
                              ))}
                              <th>操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            {modelKeys.map((modelKey) =>
                              PERIODS.map((period, periodIndex) => (
                                <tr key={`${modelKey}-${period.key}`}>
                                  {periodIndex === 0 ? (
                                    <td className={styles.modelCell} rowSpan={PERIODS.length}>
                                      <code className={styles.modelKey}>{modelKey}</code>
                                      <input
                                        type="text"
                                        className={styles.modelNameInput}
                                        value={provider.models[modelKey].name}
                                        onChange={(event) =>
                                          updateModelName(provider.key, modelKey, event.target.value)
                                        }
                                        placeholder="展示名"
                                      />
                                    </td>
                                  ) : null}
                                  <td className={styles.periodCell}>{period.label}</td>
                                  {PRICE_COLUMNS.map((column) => (
                                    <td key={column.key}>
                                      <NumberInput
                                        allowDecimal
                                        className={styles.priceInput}
                                        ariaLabel={column.label}
                                        value={provider.models[modelKey][period.key][column.key]}
                                        onChange={(next) =>
                                          updatePrice(provider.key, modelKey, period.key, column.key, next)
                                        }
                                      />
                                    </td>
                                  ))}
                                  {periodIndex === 0 ? (
                                    <td className={styles.actionCell} rowSpan={PERIODS.length}>
                                      <button
                                        type="button"
                                        className={styles.iconButton}
                                        onClick={() => removeModel(provider.key, modelKey)}
                                        title="删除该模型"
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    </td>
                                  ) : null}
                                </tr>
                              )),
                            )}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* 新增模型 */}
                    <div className={styles.addRow}>
                      <input
                        type="text"
                        className={styles.addInput}
                        value={newModelKey[provider.key] ?? ''}
                        onChange={(event) =>
                          setNewModelKey((prev) => ({ ...prev, [provider.key]: event.target.value }))
                        }
                        placeholder="新模型代号，如 deepseek-v4-pro"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => addModel(provider.key)}
                      >
                        <Plus size={13} />
                        <span>添加模型</span>
                      </button>
                    </div>
                  </div>
              </div>
            </div>
          </div>
        );
      })}

      <div className={styles.footnote}>
        说明：DeepSeek 官方按 UTC 分「空闲 / 高峰」两档（工作日 01:00-04:00 与 06:00-10:00 UTC 为高峰，
        即北京时间 09:00-12:00 与 14:00-18:00）；不分时段的厂商两档填相同值即可。
        「刷新本厂商」按该厂商的抓取地址解析其定价页，**任何一处对不上都会拒绝写入**而不是猜。
        未在官网页列出的模型在刷新时保持原值，不会被删除。
      </div>
    </div>
  );
}
