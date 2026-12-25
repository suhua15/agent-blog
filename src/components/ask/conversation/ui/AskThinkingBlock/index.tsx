'use client';

import { useEffect, useState } from 'react';
import { Brain, Check, ChevronRight, Copy } from 'lucide-react';
import type { AgentStepEvent } from '@/agent/events/steps';
import { formatElapsed } from '../../../utils/answerMetrics';
import styles from './index.module.css';

export interface AskThinkingBlockProps {
  /** 一个**模型步**（`kind === 'model'`）：思考过程是它的一部分，不是独立的一步 */
  step: AgentStepEvent;
  /** **这一段**思考的原文（该步 `contentBlocks` 里的那个 reasoning 块） */
  text: string;
  /**
   * 它是不是该步**最后一个块**（还在增长的那一个）
   *
   * 交错输出时一个模型步可以有**多段**思考：只有最后一段还在长，也只有它该显示「正在思考」。
   */
  isLatestBlock: boolean;
  /** 它是不是该步**最后一个思考块**：步级思考 token 合计只显示在这一块上 */
  isLastReasoningBlock: boolean;
  /** 这一块**第一条增量**到达的时刻（旧日志没有 → 时间列不显示） */
  startedAt?: string;
  /** 这一块**最后一条增量**到达的时刻（旧日志同上） */
  finishedAt?: string;
}

/** 收起时预览多少个字符 —— 够看出「它在往哪个方向想」，又不至于把整行撑爆 */
const PREVIEW_CHARS = 72;

/**
 * 一次模型调用的「思考过程」块（内嵌在助手气泡里，与文字段、工具块按时序交错）
 *
 * 【它是什么】上游 `reasoning_content` / `reasoning` 增量累加出的一个 reasoning 块
 * （见 `ModelOutputBlock`）。**它不是回答的一部分**：不进回答正文、不回灌给模型
 * （见 `AgentStepEvent.contentBlocks`）。交错输出时一个模型步可以有多段，界面上就有多块。
 *
 * 【为什么默认展开、又在开始说正文后自动收起】
 * 用户选定的形态是「实时流式 + 自动折叠」：思考发生时展开、边想边长（让人看到进程在动），
 * 一旦这一段**不再是该步的最后一个块**（正文或后续思考到了）就收成一行 —— 阅读的重点始终是**回答**。
 * 用户手动点过之后一律听用户的（`userExpanded` 一旦非 null 就压过自动判定），
 * 否则会出现「我点开了、它自己又给我关了」。
 *
 * 【安全】思考原文来自上游，可能包含任何字符（包括看起来像 HTML 的东西）。
 * 这里一律当**纯文本**放进 `<pre>` 由 React 转义，绝不走 `dangerouslySetInnerHTML` ——
 * 一次注入型渲染就是一个 XSS。
 *
 * 【视觉】与工具块共用 `--code-block-*` 终端语法（同族、不互相打架），靠图标 + 文案 + 元信息区分。
 */
export default function AskThinkingBlock({
  step,
  text,
  isLatestBlock,
  isLastReasoningBlock,
  startedAt,
  finishedAt,
}: AskThinkingBlockProps) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const isRunning = step.status === 'running';
  /**
   * 「正在思考」的用时需要一个**会走的钟**
   *
   * 渲染期读 `Date.now()` 是不纯的（`react-hooks/purity`：React 要求渲染可重放），
   * 所以钟放在 effect 里按秒推进。步结束之后改用两个 ISO 时间戳相减 —— 那时不再需要钟，
   * 而那两个值来自 props，渲染因此始终是纯的。
   */
  const [tickingNowMs, setTickingNowMs] = useState<number | null>(null);

  useEffect(() => {
    if (!isRunning || !startedAt) return;
    // 只让**定时器**写这个 state：在 effect 体内直接 setState 会触发
    // `react-hooks/set-state-in-effect`（多余的同步重渲染）。代价是头一秒不显示用时。
    const timer = setInterval(() => setTickingNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isRunning, startedAt]);

  /**
   * 「正在思考」与自动折叠的判据
   *
   * 这一段**不再是该步最后一个块**（正文或后续思考到了）时，就把块收起来，阅读重点交还给回答。
   * 驱动在**第一个 text 块**到达时补一帧运行中快照（服务端循环驱动接入后同样如此），
   * 所以不必等这一步结束就能收到信号。
   */
  const canExpand = text.length > 0;
  const isExpanded = canExpand && (userExpanded ?? (isRunning && isLatestBlock));

  // 时间归**这一块**：第一条思考增量 → 最后一条思考增量（不是整步、更不是整轮）。
  // 旧日志没有块时间戳 ⇒ 不显示；拿步时间冒充会得出「这块想了 7.3 秒」的假数。
  // 「还在长」只认**最后一块**：后面已经起了块（正文 / 再一段思考）⇒ 这块的 finishedAt 已冻结。
  const isBlockGrowing = isRunning && isLatestBlock;
  const blockStartMs = startedAt ? new Date(startedAt).getTime() : null;
  const blockFinishMs = finishedAt ? new Date(finishedAt).getTime() : null;
  const elapsedMs =
    blockStartMs === null
      ? null
      : isBlockGrowing
        ? tickingNowMs === null
          ? null
          : tickingNowMs - blockStartMs
        : blockFinishMs === null
          ? null
          : blockFinishMs - blockStartMs;

  // 与工具块 / 回答度量行同一口径：一秒以内报毫秒，超过报秒
  const elapsedLabel = typeof elapsedMs === 'number' && elapsedMs >= 0 ? formatElapsed(elapsedMs) : null;

  // 步级思考 token（上游权威）只挂在**最后一个思考块**上：多块时它是整步合计，不是这一块的
  const reasoningTokens =
    isLastReasoningBlock && typeof step.reasoningTokens === 'number' && step.reasoningTokens > 0
      ? step.reasoningTokens
      : null;
  const tokenLabel = reasoningTokens === null ? null : `本步思考合计 ${reasoningTokens.toLocaleString()} token`;

  // 收起时也要让人看出「这一段不是好结局」：思考没想完就中断/失败，是有信息量的事实
  const statusNote = isRunning ? null : step.status === 'aborted' ? '已中断' : step.status === 'error' ? '已失败' : null;
  const metaText = [tokenLabel, elapsedLabel, statusNote].filter(Boolean).join(' · ');

  const handleCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      console.error('复制思考过程失败:', error);
    }
  };

  return (
    <div className={styles.thinkingBlock}>
      <button
        type="button"
        className={styles.summaryRow}
        onClick={() => setUserExpanded(!isExpanded)}
        aria-expanded={isExpanded}
        disabled={!canExpand}
      >
        <ChevronRight
          size={14}
          strokeWidth={2}
          className={`${styles.chevron} ${isExpanded ? styles.chevronExpanded : ''}`}
        />
        <span className={styles.iconBadge}>
          <Brain size={12} strokeWidth={2} />
        </span>
        <span className={styles.label}>{isRunning && isLatestBlock ? '正在思考' : '思考过程'}</span>
        {!isExpanded && text && (
          <span className={styles.preview}>{text.slice(0, PREVIEW_CHARS)}</span>
        )}
        <span className={styles.meta}>{metaText}</span>
      </button>

      {isExpanded && (
        <>
          <pre className={styles.thinkingText}>{text}</pre>
          <div className={styles.footerRow}>
            <span className={styles.footerLabel}>
              思考过程不属于回答内容，仅作过程展示
            </span>
            <button
              type="button"
              className={`${styles.copyButton} ${copied ? styles.copied : ''}`}
              onClick={handleCopy}
              title="复制思考过程"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
