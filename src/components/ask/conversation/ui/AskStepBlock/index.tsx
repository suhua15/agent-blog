'use client';

import { useState } from 'react';
import { ChevronRight, Wrench, Copy, Check } from 'lucide-react';
import type { AgentStepEvent } from '@/agent/events/steps';
import {
  LIST_ARTICLE_SECTIONS_TOOL_NAME,
  READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM,
  READ_CURRENT_ARTICLE_SECTION_TOOL_NAME,
  READ_OTHER_ARTICLE_SECTION_HEADING_PARAM,
  READ_OTHER_ARTICLE_SECTION_TOOL_NAME,
  SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM,
  SEARCH_ARTICLE_SNIPPETS_TOOL_NAME,
  TOOL_ERROR_CODE,
} from '@/agent/tool/shared/contract';
import { formatElapsed } from '../../../utils/answerMetrics';
import styles from './index.module.css';

/**
 * 工具名的展示标签
 *
 * 未知工具**退回原名**、绝不猜一个好听的说法 —— 名字是线上契约里的事实，
 * 猜出来的标签会让人以为「这个工具我认识」。
 */
const TOOL_LABEL_BY_NAME: Record<string, string> = {
  [READ_CURRENT_ARTICLE_SECTION_TOOL_NAME]: '读取当前文章小节',
  [LIST_ARTICLE_SECTIONS_TOOL_NAME]: '列出文章小节',
  [SEARCH_ARTICLE_SNIPPETS_TOOL_NAME]: '检索文章片段',
  [READ_OTHER_ARTICLE_SECTION_TOOL_NAME]: '读取其它文章小节',
};

/** 工具失败码的展示说明（键取自 `TOOL_ERROR_CODE` 常量，不手抄字面量）；未知码同样退回原码 */
const TOOL_ERROR_LABEL_BY_CODE: Record<string, string> = {
  [TOOL_ERROR_CODE.unknownTool]: '模型要求了一个本轮没有声明的工具',
  [TOOL_ERROR_CODE.argumentsUnparsable]: '工具入参不是合法 JSON',
  [TOOL_ERROR_CODE.argumentsInvalid]: '工具入参字段不合法',
  [TOOL_ERROR_CODE.articleRootNotFound]: '页面上找不到文章正文容器',
  [TOOL_ERROR_CODE.sectionNotFound]: '文章里没有这个标题的小节',
  [TOOL_ERROR_CODE.articleNotFound]: '站内没有这个标识的已发布文章',
  [TOOL_ERROR_CODE.currentArticleMissing]: '本轮不在文章页，没有可读的小节',
  [TOOL_ERROR_CODE.toolDuplicateCall]: '本轮已重复调用该工具，不再执行',
  [TOOL_ERROR_CODE.toolQuotaExhausted]: '今日该工具的站点额度已用完，本轮退化为纯问答',
  [TOOL_ERROR_CODE.toolUnavailable]: '工具端点不可达（服务端未部署或登录已失效）',
  [TOOL_ERROR_CODE.toolFailed]: '工具在服务端执行失败',
};

/** 状态文案：它是**主要**信息载体，颜色只做辅助（浅色模式下颜色会重映射，只靠颜色会丢信息） */
const STATUS_LABEL_BY_STATUS: Record<string, string> = {
  running: '执行中',
  ok: '已完成',
  error: '失败',
  aborted: '已中断',
};

/**
 * 每个工具「入参里最该露出来的那一个字段」；按工具名分派，未知工具不摘要（退回 null）—— 写死某一个工具会让后来加的工具静默没有摘要
 *
 * `read_other_article_section` 取 `heading` 而非 `articleId`：id 是不透明串，对读者零信息。
 */
const TOOL_SUMMARY_PARAM_BY_NAME: Record<string, string> = {
  [READ_CURRENT_ARTICLE_SECTION_TOOL_NAME]: READ_CURRENT_ARTICLE_SECTION_HEADING_PARAM,
  [SEARCH_ARTICLE_SNIPPETS_TOOL_NAME]: SEARCH_ARTICLE_SNIPPETS_QUERY_PARAM,
  [READ_OTHER_ARTICLE_SECTION_TOOL_NAME]: READ_OTHER_ARTICLE_SECTION_HEADING_PARAM,
};

/**
 * 从工具入参里取一句人类可读的摘要
 *
 * 拿不到就返回 null —— 绝不把原始 JSON 当摘要显示（那等于没摘要）。
 *
 * ⚠️ **不要再给摘要套 `「」`**（2026-09-17 去掉）：角括号是散文里的引用号，而工具块恰恰要摆脱
 * 「这是一段引用」的读法 —— 它曾经与 markdown 引用撞成几乎一样的外观。与工具名的分隔交给
 * CSS 的 `.argument::before`。
 */
function summarizeToolArguments(
  toolName: string | null | undefined,
  rawArguments: string | null | undefined,
): string | null {
  const paramName = toolName ? TOOL_SUMMARY_PARAM_BY_NAME[toolName] : undefined;
  if (!paramName || !rawArguments) return null;

  try {
    const parsed = JSON.parse(rawArguments) as Record<string, unknown>;
    const value = parsed[paramName];
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

/** 入参格式化：JSON 就缩进，不是 JSON 就原样（它是契约里的事实，不该被吞掉） */
function formatToolArguments(rawArguments: string): string {
  try {
    return JSON.stringify(JSON.parse(rawArguments), null, 2);
  } catch {
    return rawArguments;
  }
}

export interface AskStepBlockProps {
  step: AgentStepEvent;
}

/** 展开区里可以整段复制的几样东西（各自一个复制按钮） */
type CopyableField = 'toolName' | 'arguments' | 'result';

/**
 * 展开区每段的复制按钮（工具名 / 入参 / 结果 各一个）
 *
 * 刻意做成**独立组件**而不是在 JSX 里内联两遍：内联的写法要在两处各拼一次
 * 类名与图标三元，改一处忘一处就出现两种反馈样式。
 */
function DetailCopyButton({
  fieldLabel,
  copied,
  onCopy,
}: {
  fieldLabel: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <button
      type="button"
      className={`${styles.copyButton} ${copied ? styles.copied : ''}`}
      onClick={onCopy}
      title={`复制${fieldLabel}`}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
      <span>{copied ? '已复制' : '复制'}</span>
    </button>
  );
}

/**
 * 一次工具执行的展示块（内嵌在助手气泡里，与文字段按时序交错）
 *
 * 【视觉权重必须低于正文，但要与 markdown 引用彻底分开】
 * 它是「回答之外的另一层声音」，因此刻意小一号、弱一档。
 * 靠**另一套语法**与正文拉开距离（满宽描边的深终端行 + 等宽字 + 状态点），而不是
 * 「左竖线 + 淡底」—— 后者与 `.assistantBubble blockquote` 是同一套语法，
 * 模型一在回答里写引用就分不出来（2026-09-17 用户实反馈后改版）。
 * 颜色仍只做**辅助**：状态主要靠文案里的「已完成 / 失败」承载，色觉障碍用户也读得出来。
 *
 * 【默认折叠】
 * 收起时是一行：工具名的**展示标签** + 入参摘要 + 状态 + 耗时。这样「没调工具」与「调了一次」的普通
 * 轮次视觉上几乎不变，不会把阅读节奏打散。线上契约里的原名（`step.toolName`）不占这一行，放在展开区。
 *
 * 【工具结果是不可信数据】
 * 正文来自文章 DOM，可能包含任何字符。这里一律当**纯文本**放进 `<pre>` 由 React 转义，
 * 绝不走 `dangerouslySetInnerHTML` —— 一次注入型渲染就是一个 XSS。
 */
export default function AskStepBlock({ step }: AskStepBlockProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  /** 刚刚复制成功的那一段 —— 2 秒后自动收回反馈 */
  const [copiedField, setCopiedField] = useState<CopyableField | null>(null);

  const toolLabel = (step.toolName && TOOL_LABEL_BY_NAME[step.toolName]) || step.toolName || '工具调用';
  const argumentSummary = summarizeToolArguments(step.toolName, step.toolArguments);
  const statusLabel = STATUS_LABEL_BY_STATUS[step.status] ?? step.status;
  const errorLabel = step.errorCode
    ? (TOOL_ERROR_LABEL_BY_CODE[step.errorCode] ?? step.errorCode)
    : null;

  const statusClass =
    step.status === 'running'
      ? styles.runningStatus
      : step.status === 'error'
        ? styles.errorStatus
        : step.status === 'aborted'
          ? styles.abortedStatus
          : styles.okStatus;

  // 一秒以内报毫秒，超过就报秒（本地工具通常是毫秒级，写「0.0 秒」会显得像没跑）
  const latencyLabel = typeof step.latencyMs === 'number' ? formatElapsed(step.latencyMs) : null;

  // 入参格式化只算一次：复制按钮与展示必须给出**逐字节相同**的内容，否则「复制到的」与「看到的」会不一致
  const formattedArguments = step.toolArguments ? formatToolArguments(step.toolArguments) : null;

  /**
   * 复制一段内容到剪贴板
   *
   * 与同目录的 `AskCodeBlock` 同一套做法（保持一致，不另起一种反馈）：2 秒后自动收回；
   * 失败只记日志、不弹错 —— 复制是辅助动作，不该打断阅读，诊断信息进 console。
   */
  const handleCopy = async (text: string, field: CopyableField): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch (error) {
      console.error('复制工具轨迹失败:', error);
    }
  };

  return (
    <div className={`${styles.stepBlock} ${statusClass}`}>
      <button
        type="button"
        className={styles.summaryRow}
        onClick={() => setIsExpanded((previous) => !previous)}
        aria-expanded={isExpanded}
      >
        <ChevronRight
          size={14}
          strokeWidth={2}
          className={`${styles.chevron} ${isExpanded ? styles.chevronExpanded : ''}`}
        />
        <span className={styles.iconBadge}>
          <Wrench size={12} strokeWidth={2} />
        </span>
        <span className={styles.label}>{toolLabel}</span>
        {argumentSummary && <span className={styles.argument}>{argumentSummary}</span>}
        <span className={styles.meta}>
          <span className={styles.metaDot} />
          {statusLabel}
          {latencyLabel && ` · ${latencyLabel}`}
        </span>
      </button>

      {isExpanded && (
        <div className={styles.details}>
          {errorLabel && <p className={styles.errorLine}>失败原因：{errorLabel}</p>}

          {/* 展示标签是给人看的「人话」；这一行是**线上契约里的原名** ——
              排障时要拿它去对上游日志、库里的 `tool/call.name` 与文档 */}
          {step.toolName && (
            <div className={styles.detailHeader}>
              <span className={styles.detailLabel}>
                工具名
                <code className={styles.toolNameValue}>{step.toolName}</code>
              </span>
              <DetailCopyButton
                fieldLabel="工具名"
                copied={copiedField === 'toolName'}
                onCopy={() => handleCopy(step.toolName ?? '', 'toolName')}
              />
            </div>
          )}

          {formattedArguments && (
            <div className={styles.detailSection}>
              <div className={styles.detailHeader}>
                <span className={styles.detailLabel}>入参</span>
                <DetailCopyButton
                  fieldLabel="入参"
                  copied={copiedField === 'arguments'}
                  onCopy={() => handleCopy(formattedArguments, 'arguments')}
                />
              </div>
              <pre className={styles.detailPre}>{formattedArguments}</pre>
            </div>
          )}

          {step.toolResult && (
            <div className={styles.detailSection}>
              <div className={styles.detailHeader}>
                <span className={styles.detailLabel}>结果</span>
                <DetailCopyButton
                  fieldLabel="结果"
                  copied={copiedField === 'result'}
                  onCopy={() => handleCopy(step.toolResult ?? '', 'result')}
                />
              </div>
              <pre className={styles.detailPre}>{step.toolResult}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
