'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Coins, Loader2, RotateCcw, Save, TrendingUp } from 'lucide-react';
import type { FreeBudgetPayload } from '@/agent/quota/budgetSettings';
import {
  DEFAULT_PREVIEW_ASSUMPTIONS,
  deriveBudgetPreview,
  type BudgetPreview,
  type PreviewAssumptions,
} from '@/agent/quota/budgetPreview';
import { MIN_USABLE_OUTPUT_TOKENS, PERIOD_LENGTHS, type PeriodLength } from '@/agent/quota/budget';
import { COST_MODEL } from '@/agent/context/tokenEstimate';
import NumberInput from '@/components/ui/NumberInput';
import Select from '@/components/ui/Select';
import styles from './index.module.css';

/**
 * 免费额度配置（后台「问答看板」第 5 个 tab）
 * 改的是**全局免费路径**的口径：读配置 → 表单改 → 现算预览 → 整份覆盖保存。
 * 「能聊多少轮 / 折多少汉字 / 留给上下文多少」全部出自 `deriveBudgetPreview`，这里绝不另写算式。
 */

/** GET / PUT `/api/admin/ask-budget` 的线形状（该模块拖 prisma，故 `FreeBudgetPayload` 只做类型导入） */
interface BudgetApiResponse {
  ok: boolean;
  msg?: string;
  problems?: string[];
  config?: FreeBudgetPayload;
  defaults?: FreeBudgetPayload;
  /** 固定开销（系统提示词真值 + 工具声明）：由服务端算好下发，面板现算预览时用它，不猜 */
  fixedOverheadTokens?: number;
  preview?: BudgetPreview;
}

const PERIOD_LABELS: Record<PeriodLength, string> = {
  week: 'ISO 周（周一起算）',
  month: '自然月',
};

/** NaN 兜底：派生预览只接受有限数（系数退回 `COST_MODEL`，免得除零算出 Infinity） */
function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function formatToken(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';
}

function positiveIntegerError(value: number): string | null {
  return Number.isInteger(value) && value > 0 ? null : '请填写正整数';
}

/** 系数只要求「有限正数」—— 与服务端 `parseAndValidateTokenCost` 同一条判据 */
function positiveNumberError(value: number): string | null {
  return Number.isFinite(value) && value > 0 ? null : '请填写大于 0 的数';
}

interface NumberFieldProps {
  label: string;
  unit: string;
  value: number;
  defaultValue: number;
  hint: string;
  error?: string | null;
  /** 折算系数可以是小数（2.5 / 0.6）；三个上限只能是整数 */
  allowDecimal?: boolean;
  onChange: (next: number) => void;
}

function NumberField({
  label,
  unit,
  value,
  defaultValue,
  hint,
  error,
  allowDecimal = false,
  onChange,
}: NumberFieldProps) {
  // 空着时（NaN）显示「缺省 X」：Setting 没写时服务端正是回落到缺省值
  const changed = Number.isFinite(value) && value !== defaultValue;
  return (
    <div className={styles.field}>
      <div className={styles.fieldHead}>
        <span className={styles.fieldLabel}>{label}</span>
        <span className={changed ? styles.fieldChanged : styles.fieldDefault}>
          {changed ? `已改（缺省 ${formatToken(defaultValue)}）` : `缺省 ${formatToken(defaultValue)}`}
        </span>
      </div>
      <div className={styles.fieldInputRow}>
        <NumberInput
          value={value}
          allowDecimal={allowDecimal}
          className={styles.fieldInput}
          ariaLabel={label}
          onChange={onChange}
        />
        <span className={styles.fieldUnit}>{unit}</span>
      </div>
      <div className={styles.fieldHint}>{hint}</div>
      {error ? (
        <div className={styles.fieldError}>
          <AlertTriangle size={12} />
          <span>{error}</span>
        </div>
      ) : null}
    </div>
  );
}

/** 表单值 → `deriveBudgetPreview` 的入参（接口回来的 config 只有三条系数，故补上固定开销与 `assumed*` 假设） */
function toPreviewInput(form: FreeBudgetPayload, fixedOverheadTokens: number) {
  return {
    chargedTokensPerPeriod: finiteOr(form.chargedTokensPerPeriod, 0),
    contextTokensPerSession: finiteOr(form.contextTokensPerSession, 0),
    answerMaxOutputTokens: finiteOr(form.answerMaxOutputTokens, 0),
    // 固定开销由服务端下发（含系统提示词真值）：拿不到就按 0 —— 宁可少算，也不猜
    fixedOverheadTokens: finiteOr(fixedOverheadTokens, 0),
    costModel: {
      ...COST_MODEL,
      nonAsciiTokensPerChar: finiteOr(form.coefficients.nonAsciiTokensPerChar, COST_MODEL.nonAsciiTokensPerChar),
      asciiCharsPerToken: finiteOr(form.coefficients.asciiCharsPerToken, COST_MODEL.asciiCharsPerToken),
      perMessageOverheadTokens: finiteOr(
        form.coefficients.perMessageOverheadTokens,
        COST_MODEL.perMessageOverheadTokens,
      ),
    },
  };
}

export default function AskBudgetManager() {
  const [form, setForm] = useState<FreeBudgetPayload | null>(null);
  const [defaults, setDefaults] = useState<FreeBudgetPayload | null>(null);
  /** 固定开销：服务端下发（系统提示词真值），预览与它同源 */
  const [fixedOverheadTokens, setFixedOverheadTokens] = useState(0);
  const [assumptions, setAssumptions] = useState<PreviewAssumptions>(DEFAULT_PREVIEW_ASSUMPTIONS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

  // 初次加载：面板自己在挂载时取数（不占 `handleSwitchTab` 的分支）。
  // ⚠️ 沿用项目既有写法：在 effect 内定义 async 函数再调用，避免被
  //    react-hooks/set-state-in-effect 误判（它判不出异步后续）。
  useEffect(() => {
    let isCancelled = false;

    async function loadInitial() {
      try {
        const response = await fetch('/api/admin/ask-budget', { cache: 'no-store' });
        const payload = (await response.json()) as BudgetApiResponse;
        if (isCancelled) return;
        if (!payload.ok || !payload.config || !payload.defaults) {
          setLoadError(payload.msg ?? '读取额度配置失败');
          return;
        }
        setForm(payload.config);
        setDefaults(payload.defaults);
        setFixedOverheadTokens(payload.fixedOverheadTokens ?? 0);
        // 预览假设的原值来自服务端回显（缺省假设），之后只在面板里调，不落库
        if (payload.preview) setAssumptions(payload.preview.assumptions);
      } catch (error) {
        if (!isCancelled) setLoadError(`读取额度配置异常：${String(error)}`);
      } finally {
        if (!isCancelled) setLoading(false);
      }
    }

    loadInitial();

    return () => {
      isCancelled = true;
    };
  }, []);

  const patchForm = (updater: (prev: FreeBudgetPayload) => FreeBudgetPayload) => {
    setForm((prev) => (prev ? updater(prev) : prev));
  };

  const setTopLevel = (
    field: 'chargedTokensPerPeriod' | 'contextTokensPerSession' | 'answerMaxOutputTokens',
    next: number,
  ) => {
    patchForm((prev) => ({ ...prev, [field]: next }));
  };

  const setCompaction = <K extends keyof FreeBudgetPayload['compaction']>(
    field: K,
    next: FreeBudgetPayload['compaction'][K],
  ) => {
    patchForm((prev) => ({ ...prev, compaction: { ...prev.compaction, [field]: next } }));
  };

  const setCoefficient = (field: keyof FreeBudgetPayload['coefficients'], next: number) => {
    patchForm((prev) => ({
      ...prev,
      coefficients: { ...prev.coefficients, [field]: next },
    }));
  };

  const setAssumption = (field: keyof PreviewAssumptions, next: number) => {
    setAssumptions((prev) => ({ ...prev, [field]: next }));
  };

  /** 「恢复缺省」只填表单，**不自动保存** —— 生效仍要点「保存配置」 */
  const handleRestoreDefaults = () => {
    if (!defaults) return;
    setForm(defaults);
    setProblems([]);
    setNotice({ kind: 'ok', text: '已填入代码缺省值（尚未保存）—— 点「保存配置」才会生效。' });
  };

  const handleSave = async () => {
    if (!form) return;
    setSaving(true);
    setNotice(null);
    setProblems([]);
    try {
      const response = await fetch('/api/admin/ask-budget', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const payload = (await response.json()) as BudgetApiResponse;
      if (!payload.ok) {
        // 400 的逐条问题要摊开给站长看，别合成一句「保存失败」
        setProblems(payload.problems ?? []);
        setNotice({ kind: 'error', text: payload.msg ?? '保存额度配置失败' });
        return;
      }
      if (payload.config) setForm(payload.config);
      if (payload.defaults) setDefaults(payload.defaults);
      setFixedOverheadTokens(payload.fixedOverheadTokens ?? 0);
      setNotice({
        kind: 'ok',
        text: '已保存。会话预算 / 输出上限 / 折算系数下一轮立即生效；周期额度与周期长度按「变更影响」里的快照规则生效。',
      });
    } catch (error) {
      setNotice({ kind: 'error', text: `保存异常：${String(error)}` });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className={styles.loading}>
        <Loader2 size={16} className="animate-spin" />
        <span>正在读取额度配置...</span>
      </div>
    );
  }

  if (!form || !defaults) {
    return (
      <div className={styles.panel}>
        <div className={styles.noticeError}>
          <AlertTriangle size={13} />
          <span>{loadError ?? '额度配置不可用'}</span>
        </div>
      </div>
    );
  }

  // 一切读数都来自这一个纯函数；表单（含假设）一动就现算，不留缓存
  const preview: BudgetPreview = deriveBudgetPreview(toPreviewInput(form, fixedOverheadTokens), assumptions);

  // 前端先拦一道（服务端仍是权威）：两条业务线与这条线一一对应
  const floorError =
    form.answerMaxOutputTokens >= MIN_USABLE_OUTPUT_TOKENS
      ? null
      : `输出上限不能低于 ${MIN_USABLE_OUTPUT_TOKENS}：低于它谁都问不了，宁可明确拒绝也不要生成半句话。`;
  const budgetError =
    form.answerMaxOutputTokens < form.contextTokensPerSession
      ? null
      : '输出上限必须小于会话预算，否则每一轮都会被单会话上下文拒掉。';
  const outputError = positiveIntegerError(form.answerMaxOutputTokens) ?? floorError ?? budgetError;

  const budgetFieldError = positiveIntegerError(form.contextTokensPerSession);
  const periodFieldError = positiveIntegerError(form.chargedTokensPerPeriod);
  const coefficientErrors = {
    nonAsciiTokensPerChar: positiveNumberError(form.coefficients.nonAsciiTokensPerChar),
    asciiCharsPerToken: positiveNumberError(form.coefficients.asciiCharsPerToken),
    perMessageOverheadTokens: positiveNumberError(form.coefficients.perMessageOverheadTokens),
  };

  const compaction = form.compaction;
  const compactionErrors = {
    triggerRatio:
      compaction.triggerRatio >= 0.1 && compaction.triggerRatio <= 0.95
        ? null
        : '触发水位必须在 0.1–0.95 之间',
    head: positiveIntegerError(compaction.toolResultHeadChars),
    tail: positiveIntegerError(compaction.toolResultTailChars),
    sum:
      compaction.toolResultHeadChars + compaction.toolResultTailChars >= 200
        ? null
        : 'head + tail 必须 ≥ 200 字符，否则裁完跟没裁一样',
    summaryMaxTokens:
      Number.isSafeInteger(compaction.summaryMaxTokens) &&
      compaction.summaryMaxTokens >= 256 &&
      compaction.summaryMaxTokens <= 4096
        ? null
        : '输出上限必须是 256–4096 的整数',
  };
  const compactionValid = Object.values(compactionErrors).every((error) => error === null);

  const numbersValid =
    periodFieldError === null &&
    budgetFieldError === null &&
    outputError === null &&
    coefficientErrors.nonAsciiTokensPerChar === null &&
    coefficientErrors.asciiCharsPerToken === null &&
    coefficientErrors.perMessageOverheadTokens === null &&
    compactionValid;

  const periodChanged = form.periodLength !== defaults.periodLength;

  return (
    <div className={styles.panel}>
      {/* ===== 顶栏：恢复缺省 + 保存 ===== */}
      <div className={styles.toolbar}>
        <div className={styles.metaBlock}>
          <div className={styles.metaLine}>
            <Coins size={14} />
            <span className={styles.metaValue}>当前生效的免费额度配置</span>
            <span className={styles.metaHint}>改完点「保存配置」整份覆盖；各栏位的生效范围见下方「变更影响」</span>
          </div>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.secondaryButton} onClick={handleRestoreDefaults} disabled={saving}>
            <RotateCcw size={13} />
            <span>恢复缺省</span>
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={handleSave}
            disabled={saving || !numbersValid}
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            <span>{saving ? '保存中...' : '保存配置'}</span>
          </button>
        </div>
      </div>

      {notice ? (
        <div className={notice.kind === 'ok' ? styles.noticeOk : styles.noticeError}>
          {notice.kind === 'ok' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
          <span>{notice.text}</span>
        </div>
      ) : null}

      {problems.length > 0 ? (
        <div className={styles.noticeError}>
          <AlertTriangle size={13} />
          <div>
            <div className={styles.noticeTitle}>校验未通过，未写入任何改动：</div>
            <ul className={styles.noticeList}>
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {/* ===== 额度与预算 ===== */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>额度与预算</div>
        <div className={styles.fieldGrid}>
          <NumberField
            label="周期额度"
            unit="token / 周期"
            value={form.chargedTokensPerPeriod}
            defaultValue={defaults.chargedTokensPerPeriod}
            hint="周期总账：同一用户一个周期内实收 token 的上限"
            error={periodFieldError}
            onChange={(next) => setTopLevel('chargedTokensPerPeriod', next)}
          />
          <NumberField
            label="会话预算"
            unit="token / 会话"
            value={form.contextTokensPerSession}
            defaultValue={defaults.contextTokensPerSession}
            hint="单会话上下文：整个会话的上下文 + 固定开销 + 输出预留之和 ≤ 它"
            error={budgetFieldError}
            onChange={(next) => setTopLevel('contextTokensPerSession', next)}
          />
          <NumberField
            label="输出上限"
            unit="token / 轮"
            value={form.answerMaxOutputTokens}
            defaultValue={defaults.answerMaxOutputTokens}
            hint="思考 + 回答共用这一份（上游 max_tokens）"
            error={outputError}
            onChange={(next) => setTopLevel('answerMaxOutputTokens', next)}
          />
          <div className={styles.field}>
            <div className={styles.fieldHead}>
              <span className={styles.fieldLabel}>周期长度</span>
              <span className={periodChanged ? styles.fieldChanged : styles.fieldDefault}>
                {periodChanged
                  ? `已改（缺省 ${PERIOD_LABELS[defaults.periodLength]}）`
                  : `缺省 ${PERIOD_LABELS[defaults.periodLength]}`}
              </span>
            </div>
            <div className={styles.fieldInputRow}>
              <Select
                className={styles.fieldSelect}
                ariaLabel="周期长度"
                value={form.periodLength}
                options={PERIOD_LENGTHS.map((length) => ({ value: length, label: PERIOD_LABELS[length] }))}
                onChange={(next) => patchForm((prev) => ({ ...prev, periodLength: next as PeriodLength }))}
              />
            </div>
            <div className={styles.fieldHint}>只决定账本怎么分组，不影响单价</div>
          </div>
        </div>
      </section>

      {/* ===== 上下文压缩 · 工具裁剪 ===== */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>上下文压缩 · 工具裁剪</div>
        <div className={styles.sectionHint}>
          每步模型调用前，上下文到水位就把超长工具结果换成「前 head + 中段省略 + 后 tail」，不改身份、不删行
        </div>
        <div className={styles.fieldGrid}>
          <div className={styles.field}>
            <div className={styles.fieldHead}>
              <span className={styles.fieldLabel}>自动裁剪</span>
              <span className={compaction.autoEnabled === defaults.compaction.autoEnabled ? styles.fieldDefault : styles.fieldChanged}>
                {compaction.autoEnabled === defaults.compaction.autoEnabled
                  ? `缺省 ${defaults.compaction.autoEnabled ? '开启' : '关闭'}`
                  : `已改（缺省 ${defaults.compaction.autoEnabled ? '开启' : '关闭'}）`}
              </span>
            </div>
            <div className={styles.fieldInputRow}>
              <Select
                className={styles.fieldSelect}
                ariaLabel="自动裁剪"
                value={compaction.autoEnabled ? 'on' : 'off'}
                options={[
                  { value: 'on', label: '开启' },
                  { value: 'off', label: '关闭' },
                ]}
                onChange={(next) => setCompaction('autoEnabled', next === 'on')}
              />
            </div>
            <div className={styles.fieldHint}>关闭后不再写新的裁剪行（已写入的保留）</div>
          </div>
          <NumberField
            label="触发水位"
            unit="× 会话预算"
            value={compaction.triggerRatio}
            defaultValue={defaults.compaction.triggerRatio}
            hint="上下文估算 ≥ 会话预算 × 它才裁剪（0.1–0.95）；摘要也用这同一个水位"
            error={compactionErrors.triggerRatio}
            allowDecimal
            onChange={(next) => setCompaction('triggerRatio', next)}
          />
          <NumberField
            label="保留头部"
            unit="字符"
            value={compaction.toolResultHeadChars}
            defaultValue={defaults.compaction.toolResultHeadChars}
            hint="工具结果开头保留的字符数"
            error={compactionErrors.head}
            onChange={(next) => setCompaction('toolResultHeadChars', next)}
          />
          <NumberField
            label="尾部预算"
            unit="字符（含省略标记）"
            value={compaction.toolResultTailChars}
            defaultValue={defaults.compaction.toolResultTailChars}
            hint="实际尾部 = 预算 − 标记长度（12）；head + 预算 必须 ≥ 200"
            error={compactionErrors.tail ?? compactionErrors.sum}
            onChange={(next) => setCompaction('toolResultTailChars', next)}
          />
        </div>
      </section>

      {/* ===== 上下文压缩 · 摘要 ===== */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>上下文压缩 · 摘要</div>
        <div className={styles.sectionHint}>
          裁剪后仍到水位时，把**当前轮之前的全部轮次**压成一份检查点；同一轮最多一次，摘要调用计入用户额度
        </div>
        <div className={styles.fieldGrid}>
          <div className={styles.field}>
            <div className={styles.fieldHead}>
              <span className={styles.fieldLabel}>自动摘要</span>
              <span
                className={
                  compaction.summaryEnabled === defaults.compaction.summaryEnabled
                    ? styles.fieldDefault
                    : styles.fieldChanged
                }
              >
                {compaction.summaryEnabled === defaults.compaction.summaryEnabled
                  ? `缺省 ${defaults.compaction.summaryEnabled ? '开启' : '关闭'}`
                  : `已改（缺省 ${defaults.compaction.summaryEnabled ? '开启' : '关闭'}）`}
              </span>
            </div>
            <div className={styles.fieldInputRow}>
              <Select
                className={styles.fieldSelect}
                ariaLabel="自动摘要"
                value={compaction.summaryEnabled ? 'on' : 'off'}
                options={[
                  { value: 'on', label: '开启' },
                  { value: 'off', label: '关闭' },
                ]}
                onChange={(next) => setCompaction('summaryEnabled', next === 'on')}
              />
            </div>
            <div className={styles.fieldHint}>关闭后只做工具裁剪</div>
          </div>
          <div className={styles.field}>
            <div className={styles.fieldHead}>
              <span className={styles.fieldLabel}>手动 /compact</span>
              <span
                className={
                  compaction.manualEnabled === defaults.compaction.manualEnabled
                    ? styles.fieldDefault
                    : styles.fieldChanged
                }
              >
                {compaction.manualEnabled === defaults.compaction.manualEnabled
                  ? `缺省 ${defaults.compaction.manualEnabled ? '开启' : '关闭'}`
                  : `已改（缺省 ${defaults.compaction.manualEnabled ? '开启' : '关闭'}）`}
              </span>
            </div>
            <div className={styles.fieldInputRow}>
              <Select
                className={styles.fieldSelect}
                ariaLabel="手动 /compact"
                value={compaction.manualEnabled ? 'on' : 'off'}
                options={[
                  { value: 'on', label: '允许' },
                  { value: 'off', label: '禁止' },
                ]}
                onChange={(next) => setCompaction('manualEnabled', next === 'on')}
              />
            </div>
            <div className={styles.fieldHint}>关闭后用户发 `/compact` 直接拒绝</div>
          </div>
          <NumberField
            label="摘要输出上限"
            unit="token / 次"
            value={compaction.summaryMaxTokens}
            defaultValue={defaults.compaction.summaryMaxTokens}
            hint="这是**正文**输出上限，请求时另加 4,096 思考 headroom；256–4096"
            error={compactionErrors.summaryMaxTokens}
            onChange={(next) => setCompaction('summaryMaxTokens', next)}
          />
        </div>
      </section>

      {/* ===== 折算系数 ===== */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>折算系数</div>
        <div className={styles.sectionHint}>字符 → token 的换算率，改了立即生效</div>
        <div className={styles.fieldGrid}>
          <NumberField
            label="非 ASCII 每字 token"
            unit="token / 字"
            value={form.coefficients.nonAsciiTokensPerChar}
            defaultValue={defaults.coefficients.nonAsciiTokensPerChar}
            hint="汉字 / emoji / 全角标点等，每个字符折算多少 token"
            error={coefficientErrors.nonAsciiTokensPerChar}
            allowDecimal
            onChange={(next) => setCoefficient('nonAsciiTokensPerChar', next)}
          />
          <NumberField
            label="ASCII 每 token 字符数"
            unit="字符 / token"
            value={form.coefficients.asciiCharsPerToken}
            defaultValue={defaults.coefficients.asciiCharsPerToken}
            hint="英文、数字、英文标点：约多少个字符算 1 个 token"
            error={coefficientErrors.asciiCharsPerToken}
            allowDecimal
            onChange={(next) => setCoefficient('asciiCharsPerToken', next)}
          />
          <NumberField
            label="每条消息固定开销"
            unit="token / 条"
            value={form.coefficients.perMessageOverheadTokens}
            defaultValue={defaults.coefficients.perMessageOverheadTokens}
            hint="协议层（role 字段、分隔符等）每条消息的固定开销"
            error={coefficientErrors.perMessageOverheadTokens}
            allowDecimal
            onChange={(next) => setCoefficient('perMessageOverheadTokens', next)}
          />
        </div>
      </section>

      {/* ===== 变更影响（四条铁律，界面必须如实说清） ===== */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>变更影响</div>
        <div className={styles.impactBox}>
          <ul className={styles.impactList}>
            <li>
              周期额度上限是<strong>快照</strong>：改了它，老用户本周期不变、新用户立即按新值开通；
              要让老用户也生效须走「运维批量调整」（尚未做）。
            </li>
            <li>
              会话预算 / 输出上限 / 折算系数是<strong>每请求参数</strong>：<strong>下一轮立即生效</strong>
              （系数即时生效，不留快照）。
            </li>
            <li>
              <strong>周期长度</strong>改的是「往哪本账记」：月→周 = 每本账各得一份（多发）、 周→月 =
              回到月那本账（少发）；低频旋钮。
            </li>
            <li>
              <AlertTriangle size={12} /> 用户额度行上的「耗尽锁」（<code>exhaustedAt</code>）
              <strong>不会自动清除</strong>：同一周期内调高额度<strong>救不回</strong>
              已被锁定的用户，只等下一周期自动解锁。
            </li>
          </ul>
        </div>
      </section>

      {/* ===== 实时预览（全部出自 deriveBudgetPreview） ===== */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>实时预览</div>
        <div className={styles.sectionHint}>按下面的假设现算 —— 只给量级参考；真正放不放行由服务端闸门判定。</div>
        <div className={styles.previewBox}>
          <div className={styles.previewGrid}>
            <div className={styles.previewCard}>
              <span className={styles.previewLabel}>会话预算</span>
              <span className={styles.previewValue}>
                {formatToken(preview.sessionBudgetTokens)}
                <span className={styles.previewUnit}>token / 会话</span>
              </span>
              <span className={styles.previewHint}>单会话上下文的上限，也是上下文圆环的分母</span>
            </div>
            <div className={styles.previewCard}>
              <span className={styles.previewLabel}>输出上限</span>
              <span className={styles.previewValue}>
                {formatToken(preview.outputCapTokens)}
                <span className={styles.previewUnit}>
                  token / 轮（≈ {formatToken(preview.outputCapNonAsciiChars)} 汉字）
                </span>
              </span>
              <span className={styles.previewHint}>思考 + 回答共用；折成汉字只给量级</span>
            </div>
            <div className={styles.previewCard}>
              <span className={styles.previewLabel}>留给对话上下文的额度</span>
              <span className={styles.previewValue}>
                {formatToken(preview.contextRoomTokens)}
                <span className={styles.previewUnit}>token / 会话</span>
              </span>
              <span className={styles.previewHint}>会话预算扣掉固定开销与输出预留后剩下的；不够就是 0</span>
            </div>
            <div className={styles.previewCard}>
              <span className={styles.previewLabel}>每轮典型实收</span>
              <span className={styles.previewValue}>
                {formatToken(preview.typicalTurnBilledTokens)}
                <span className={styles.previewUnit}>token / 轮</span>
              </span>
              <span className={styles.previewHint}>按当前假设那一轮算的实收（含系统提示词固定开销）</span>
            </div>
            <div className={styles.previewCard}>
              <span className={styles.previewLabel}>每周期约</span>
              <span className={styles.previewValue}>
                <strong>{formatToken(preview.turnsPerPeriod)}</strong>
                <span className={styles.previewUnit}>轮 / 周期</span>
              </span>
              <span className={styles.previewHint}>周期额度 ÷ 每轮典型实收；按「每轮都这么花」估</span>
            </div>
          </div>

          <div className={styles.assumptionBox}>
            <div className={styles.assumptionHeader}>
              <span className={styles.assumptionTitle}>
                <TrendingUp size={12} /> 预览假设
              </span>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setAssumptions(DEFAULT_PREVIEW_ASSUMPTIONS)}
              >
                <RotateCcw size={12} />
                <span>用缺省假设</span>
              </button>
            </div>
            <div className={styles.assumptionNote}>
              假设只用于预览，不落库、不影响判定 —— 一轮大概带多少历史、问多长、答多长（按汉字算）。
            </div>
            <div className={styles.assumptionRow}>
              <div className={styles.assumptionField}>
                <span className={styles.assumptionLabel}>历史字数</span>
                <NumberInput
                  value={assumptions.historyChars}
                  className={styles.assumptionInput}
                  ariaLabel="假设：历史字数"
                  onChange={(next) => setAssumption('historyChars', next)}
                />
              </div>
              <div className={styles.assumptionField}>
                <span className={styles.assumptionLabel}>提问字数</span>
                <NumberInput
                  value={assumptions.questionChars}
                  className={styles.assumptionInput}
                  ariaLabel="假设：提问字数"
                  onChange={(next) => setAssumption('questionChars', next)}
                />
              </div>
              <div className={styles.assumptionField}>
                <span className={styles.assumptionLabel}>回答字数</span>
                <NumberInput
                  value={assumptions.answerChars}
                  className={styles.assumptionInput}
                  ariaLabel="假设：回答字数"
                  onChange={(next) => setAssumption('answerChars', next)}
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className={styles.footnote}>
        口径出处：docs/topics/划词问答agent/免费路径/01-额度与预算模型.md §1 / §10。 「周期额度」是快照，改动只对
        <strong>往后</strong>开通的用户立即生效；其余栏位是每请求参数，下一轮即生效。 保存会整份覆盖五个 Setting
        行，并在服务器日志里留下「谁 / 何时 / 旧值 → 新值」。
      </div>
    </div>
  );
}
