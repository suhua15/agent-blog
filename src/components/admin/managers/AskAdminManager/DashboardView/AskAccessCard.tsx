'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RotateCcw, Save, ShieldCheck } from 'lucide-react';
import NumberInput from '@/components/ui/NumberInput';
import { toast } from '@/components/ui/Toast';
import type { GateSettings } from '@/lib/authLimits/gateSettings';
import styles from './AskAccessCard.module.css';

/**
 * 「准入与发信」卡（P0-25 / P0-26，挂在大盘概览）：一屏两件事 —— **看见**今天的实况（各档用了多少 /
 * 有没有人被锁 / 有没有人额度耗尽），**改得动**那六条可调闸值（被刷时把名额或轮速率填 0 就收口，不必发版）。
 * 请求级两条与同邮箱 / 来源 IP 那几条是常量，只显示上限、不进表单。
 */

const ACCESS_ENDPOINT = '/api/admin/ask/access';

interface AccessUsage {
  minuteRequests: number;
  /** 本分钟全站问答轮数（含被闸拒掉的）—— 上限是**每账号**的 `turnsPerMinute`，故随它一起显示 */
  minuteTurns: number;
  minuteSends: number;
  hourSends: number;
  todaySends: number;
  todayNewUsers: number;
  lockedAccounts: number;
  exhaustedAccounts: number;
  /** 额度耗尽那一行的周期键（东八区）：显示出来才知道「本周期」是哪一段 */
  period: string;
}

interface AccessApiResponse {
  ok: boolean;
  msg?: string;
  problems?: string[];
  gates?: GateSettings;
  defaults?: GateSettings;
  requestLimits?: { allPerMinute: number; ipPerMinute: number };
  usage?: AccessUsage;
}

interface GateField {
  name: keyof GateSettings;
  label: string;
  unit: string;
  hint: string;
}

const GATE_FIELDS: GateField[] = [
  {
    name: 'turnsPerMinute',
    label: '每账号轮速率 · 每分钟',
    unit: '轮',
    hint: '与并发闸（在飞 3）是两个轴：它是挡「累计速率」，脚本刷不动',
  },
  {
    name: 'sendPerMinute',
    label: '全站发信 · 每分钟',
    unit: '封',
    hint: '治突刺：邮件商的风控按分钟看域名声誉',
  },
  {
    name: 'sendPerHour',
    label: '全站发信 · 每小时',
    unit: '封',
    hint: '要低于日档，否则它永远轮不到先触发',
  },
  {
    name: 'sendPerDay',
    label: '全站发信 · 每天',
    unit: '封',
    hint: '激活信与重置信合计（只计真发出去的）',
  },
  {
    name: 'activationPerHour',
    label: '激活名额 · 每小时',
    unit: '个',
    hint: '滚动 60 分钟内的新账号数',
  },
  {
    name: 'activationPerDay',
    label: '激活名额 · 每天',
    unit: '个',
    hint: '东八区自然日内的新账号数',
  },
];

/** 六条都必须是非负整数（输入框清空回传 NaN，不算数）—— 与服务端那条校验同一条判据 */
function validateGates(gates: GateSettings): string[] {
  const problems: string[] = [];
  for (const field of GATE_FIELDS) {
    const value = gates[field.name];
    if (!Number.isSafeInteger(value) || value < 0) {
      problems.push(`${field.label}：请填 ≥ 0 的整数`);
    }
  }
  return problems;
}

/** 取数（不碰 state）：失败返回 null，交给调用方决定降级 —— 效果里也就不会同步 setState */
async function fetchAccess(): Promise<AccessApiResponse | null> {
  try {
    const response = await fetch(ACCESS_ENDPOINT);
    return (await response.json()) as AccessApiResponse;
  } catch {
    return null;
  }
}

export default function AskAccessCard() {
  const [gates, setGates] = useState<GateSettings | null>(null);
  const [saved, setSaved] = useState<GateSettings | null>(null);
  const [defaults, setDefaults] = useState<GateSettings | null>(null);
  const [requestLimits, setRequestLimits] = useState<{ allPerMinute: number; ipPerMinute: number } | null>(null);
  const [usage, setUsage] = useState<AccessUsage | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const apply = useCallback((data: AccessApiResponse) => {
    if (!data.ok || !data.gates || !data.defaults) return;
    setGates(data.gates);
    setSaved(data.gates);
    setDefaults(data.defaults);
    setRequestLimits(data.requestLimits ?? null);
    setUsage(data.usage ?? null);
  }, []);

  const reload = useCallback(async () => {
    const data = await fetchAccess();
    if (data) apply(data);
  }, [apply]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await fetchAccess();
      if (cancelled || !data) return;
      apply(data);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [apply]);

  const handleSave = useCallback(async () => {
    if (!gates) return;

    const found = validateGates(gates);
    setProblems(found);
    if (found.length > 0) return;

    setSaving(true);
    try {
      const response = await fetch(ACCESS_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(gates),
      });
      const data = (await response.json()) as AccessApiResponse;
      if (!data.ok) {
        setProblems(data.problems ?? [data.msg ?? '保存失败']);
        return;
      }
      setProblems([]);
      toast.success('闸值已保存，下一次请求立即生效');
      await reload();
    } catch {
      setProblems(['网络异常，闸值未保存']);
    } finally {
      setSaving(false);
    }
  }, [gates, reload]);

  const dirty = gates !== null && saved !== null && JSON.stringify(gates) !== JSON.stringify(saved);

  /** 一档用量：`limit` 为 null 的只报数（它的上限是每账号口径，全站数没有分母） */
  interface UsageRow {
    label: string;
    used: number;
    limit: number | null;
    note: string;
  }

  const usageRows: UsageRow[] =
    usage && gates && requestLimits
      ? [
          {
            label: '本分钟请求（全站）',
            used: usage.minuteRequests,
            limit: requestLimits.allPerMinute,
            note: `每 IP ${requestLimits.ipPerMinute} 次/分钟`,
          },
          {
            label: '本分钟问答轮数（全站）',
            used: usage.minuteTurns,
            limit: null,
            note: `每账号上限 ${gates.turnsPerMinute} 轮/分钟`,
          },
          {
            label: '本分钟发信（全站）',
            used: usage.minuteSends,
            limit: gates.sendPerMinute,
            note: '',
          },
          {
            label: '本小时发信（全站）',
            used: usage.hourSends,
            limit: gates.sendPerHour,
            note: '',
          },
          {
            label: '今日发信（全站）',
            used: usage.todaySends,
            limit: gates.sendPerDay,
            note: '',
          },
          {
            label: '今日新账号',
            used: usage.todayNewUsers,
            limit: gates.activationPerDay,
            note: '',
          },
        ]
      : [];

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <span className={styles.cardTitle}>
          <ShieldCheck size={15} /> 准入与发信（注册限流 · 轮速率）
        </span>
        <div className={styles.headActions}>
          {defaults ? (
            <button type="button" className={styles.ghostButton} onClick={() => setGates(defaults)} disabled={saving}>
              <RotateCcw size={13} /> 恢复缺省
            </button>
          ) : null}
          <button type="button" className={styles.saveButton} onClick={handleSave} disabled={saving || !dirty}>
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
            保存
          </button>
        </div>
      </div>

      {loading || !gates || !defaults ? (
        <div className={styles.usageNote}>
          <Loader2 size={13} className="animate-spin" /> 正在读取闸值…
        </div>
      ) : (
        <>
          <div className={styles.fieldGrid}>
            {GATE_FIELDS.map((field) => {
              const value = gates[field.name];
              const changed = value !== defaults[field.name];
              return (
                <div key={field.name} className={styles.field}>
                  <div className={styles.fieldLabelRow}>
                    <span className={styles.fieldLabel}>{field.label}</span>
                    <span className={changed ? styles.fieldDefaultChanged : styles.fieldDefault}>
                      (缺省 {defaults[field.name]})
                    </span>
                  </div>
                  <div className={styles.fieldInputRow}>
                    <NumberInput
                      value={value}
                      allowDecimal={false}
                      className={styles.fieldInput}
                      ariaLabel={field.label}
                      onChange={(next) => setGates((prev) => (prev ? { ...prev, [field.name]: next } : prev))}
                    />
                    <span className={styles.fieldUnit}>{field.unit}</span>
                  </div>
                  <div className={styles.fieldHint}>{field.hint}</div>
                </div>
              );
            })}
          </div>

          <div className={styles.fieldHint}>
            填 0 = 关掉这一档：轮速率 0 等于停掉问答，名额 0 等于关死注册，发信 0 等于全站不发信。 请求级闸
            {requestLimits
              ? `（全站 ${requestLimits.allPerMinute} 次/分钟、每 IP ${requestLimits.ipPerMinute} 次/分钟）`
              : ''}
            是常量，不进这张表单。
          </div>

          {problems.length > 0 ? (
            <div className={styles.problems}>
              {problems.map((problem) => (
                <span key={problem} className={styles.problemLine}>
                  <AlertTriangle size={12} /> {problem}
                </span>
              ))}
            </div>
          ) : null}

          {usage ? (
            <div className={styles.usageGrid}>
              {usageRows.map((row) => (
                <div key={row.label} className={styles.usageItem}>
                  <span className={styles.usageLabel}>{row.label}</span>
                  <span
                    className={
                      row.limit !== null && row.used >= row.limit
                        ? `${styles.usageValue} ${styles.usageValueDanger}`
                        : styles.usageValue
                    }
                  >
                    {row.limit === null ? row.used : `${row.used} / ${row.limit}`}
                  </span>
                  {row.note ? <span className={styles.fieldHint}>{row.note}</span> : null}
                </div>
              ))}

              <div className={styles.usageItem}>
                <span className={styles.usageLabel}>当前被失败锁锁住的账号</span>
                <span
                  className={
                    usage.lockedAccounts > 0 ? `${styles.usageValue} ${styles.usageValueDanger}` : styles.usageValue
                  }
                >
                  {usage.lockedAccounts}
                </span>
              </div>

              <div className={styles.usageItem}>
                <span className={styles.usageLabel}>本周期额度耗尽账号（{usage.period}）</span>
                <span
                  className={
                    usage.exhaustedAccounts > 0 ? `${styles.usageValue} ${styles.usageValueDanger}` : styles.usageValue
                  }
                >
                  {usage.exhaustedAccounts}
                </span>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
