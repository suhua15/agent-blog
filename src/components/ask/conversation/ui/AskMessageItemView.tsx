'use client';

import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Loader2 } from 'lucide-react';
import type { AgentStepEvent } from '@/agent/events/steps';
import { buildAssistantSegments } from '@/agent/events/assistantSegments';
import AskQuoteLine from '../../dialog/AskQuoteLine';
import { buildAnswerMetrics, formatElapsed } from '../../utils/answerMetrics';
import AskCodeBlock from './AskCodeBlock';
import AskStepBlock from './AskStepBlock';
import AskThinkingBlock from './AskThinkingBlock';
import styles from '../index.module.css';
import type { AskMessageItem } from '../types';

/** 失败轮的短句（`errorCode` 来自 `turn/end`）；`timeout` / `length_truncated` 另有专属徽标 */
const FAILED_TURN_LABELS: Record<string, string> = {
  transport_error: '上游连接中断，本轮未完成',
  server_error: '上游服务异常，本轮未完成',
  rate_limited: '上游限流，本轮未完成',
  insufficient_quota: '上游余额不足，本轮未完成',
  auth_failed: '模型鉴权失败，请联系站长',
  context_overflow: '上下文超出模型窗口',
  channel_unavailable: '模型通道不可用',
  content_filter: '回答被安全策略过滤',
  insufficient_system_resource: '上游资源不足，本轮未完成',
  quota_exhausted: '免费额度已用完',
  turn_budget_exhausted: '本轮额度已用完',
};

interface AskMessageItemViewProps {
  /** 消息项 —— 直接用数据层那个**按角色可辨识的联合**，不再手抄一张平行字段表 */
  msg: AskMessageItem;
  isGenerating?: boolean;
  isLast?: boolean;
  /** 点击提问下方引用行尾的 `§` chip 时触发（跳回文章对应小节） */
  onNavigateHeading?: (heading: string) => void;
  /**
   * 点击失败态提问上的红叹号时触发（`messageId` = 那条提问）。
   * 不传 = 这一处不提供服务（历史回放 / 审计抽屉看的是别人的会话，本就没有发送态）。
   */
  onRetry?: (messageId: string) => void;
  /**
   * 本轮的执行轨迹（模型步 / 工具步）
   *
   * 传了且非空时，气泡正文按**真实时序**拆成「文字段 / 工具块」交错渲染
   * （模型说一句 → 工具块 → 接着答，见 `@/agent/events/assistantSegments`）；
   * 不传（历史列表、免费路径、本次改动之前落库的历史行）就退回渲染整段 `content`。
   *
   * 因此它是**可选**参数：`AskHistoryList` 与后台控制台那一侧一行都不用改。
   */
  steps?: AgentStepEvent[];
  /**
   * meta 行的角色前缀
   *
   * 缺省按「谁在看」来定：用户消息显示「我」（提问者本人视角），助手消息显示模型名。
   * 旁观视角（管理端「全站问答审计」抽屉看的是**别人的**会话）必须传 —— 那里显示「我」
   * 会把别人的提问说成管理员自己发的。
   */
  metaLabel?: string;
}

/**
 * 答案正文的 markdown 渲染
 *
 * 抽成组件是因为它现在有**两个调用点**：没有轨迹时的整段正文，与有轨迹时的逐段正文。
 * 两处必须是同一份实现 —— 各写一遍就会漂移成「代码块高亮在一种消息里有、在另一种里没有」。
 */
function AnswerMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        // ① 拦截外层的 <pre> 容器，替换为自定义带复制/Mac圆点的 AskCodeBlock
        pre({ children }) {
          if (React.isValidElement(children)) {
            const childProps = children.props as { className?: string; children?: React.ReactNode };
            const rawCode = String(childProps.children || '').replace(/\n$/, '');
            const match = /language-([a-zA-Z0-9_-]+)/.exec(childProps.className || '');
            const language = match ? match[1] : '';
            return <AskCodeBlock code={rawCode} language={language} />;
          }
          return <pre>{children}</pre>;
        },

        // ② 拦截普通的 <code> 标签（处理行内代码）
        code({ className, children, ...props }) {
          const match = /language-([a-zA-Z0-9_-]+)/.exec(className || '');
          const rawString = String(children || '');

          if (match || rawString.includes('\n')) {
            return <AskCodeBlock code={rawString.replace(/\n$/, '')} language={match ? match[1] : ''} />;
          }

          return (
            <code className={styles.inlineCode} {...props}>
              {children}
            </code>
          );
        },

        // ③ 拦截外链，新窗口安全打开
        a({ href, children, ...props }) {
          return (
            <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
              {children}
            </a>
          );
        },
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

/**
 * 划词问答消息项共享展示组件（Single Source of Truth）：
 * - 【当前提问】(AskMessageList) 与 【历史问答展开】(AskHistoryList) 统一复用此组件
 * - 内部集成 ReactMarkdown、GFM 表格/列表、AskCodeBlock 代码高亮/复制、金色行内代码等全套规范
 * - 后续只需在此组件内修改，双端视觉和交互实时保持 100% 同步
 */
export default function AskMessageItemView({
  msg,
  isGenerating = false,
  isLast = false,
  onNavigateHeading,
  onRetry,
  steps,
  metaLabel,
}: AskMessageItemViewProps) {
  const isUser = msg.role === 'user';
  const isSystem = msg.role === 'system';
  // 联合在这里**一次性收窄**：下面不再出现「角色专属字段」的裸访问（那些字段只存在于某一支上）
  const model = msg.role === 'assistant' ? msg.model : undefined;
  const outcome = msg.role === 'assistant' ? msg.outcome : undefined;
  const errorCode = msg.role === 'assistant' ? msg.errorCode : undefined;
  const selectionQuote = msg.role === 'user' ? msg.selectionQuote : undefined;
  const selectionHeading = msg.role === 'user' ? msg.selectionHeading : undefined;
  const send = msg.role === 'user' ? msg.send : undefined;
  const streamStatus = msg.role === 'assistant' ? msg.streamStatus : undefined;
  /** 失败轮的通用徽标；`timeout` / `length_truncated` 走下面各自的专属徽标，避免同一条回答挂两枚 */
  const failureLabel =
    outcome === 'error' && errorCode !== 'timeout' && errorCode !== 'length_truncated'
      ? (FAILED_TURN_LABELS[errorCode ?? ''] ?? '本轮失败')
      : null;

  // 回答底部那一行：产出 token + 真实墙钟。没有 usage（失败轮 / 旧历史）时整行不出。
  const answerMetrics =
    msg.role === 'assistant' ? buildAnswerMetrics({ atom: msg.atom, steps: msg.steps }) : null;

  // 只有助手回答才有「执行过程」。`steps` 为空（免费路径 / 历史列表 / 本次改动之前的历史行）
  // 时这里为 null，下面退回渲染整段 `content` —— 与改动之前的行为逐字一致。
  const answerSegments =
    !isUser && !isSystem && steps && steps.length > 0
      ? buildAssistantSegments(msg.content, steps)
      : null;

  // 光标跟着**最后一段文字**走：若末尾是正在执行的工具块，块自己会显示「执行中」，
  // 光标再叠一个反而像是回答还在往下写。
  const lastSegment = answerSegments?.[answerSegments.length - 1];
  const trailingTextSegmentKey = lastSegment?.kind === 'text' ? lastSegment.key : null;

  // 角色类只用来区分两种排版：用户靠右、系统提示用虚线块。**AI 回答不加类** ——
  // 它既没有色块也不需要额外对齐（默认靠左全宽），而引用一个不存在的类名
  // 会在 className 里留下字面量 `undefined`。
  const roleClass = isSystem ? styles.systemMessage : isUser ? styles.userMessage : null;

  return (
    <div className={roleClass ? `${styles.messageItem} ${roleClass}` : styles.messageItem}>
      <div className={styles.messageBody}>
        <div className={styles.messageMeta}>
          {metaLabel ?? (isSystem ? '系统提示' : isUser ? '我' : model || 'AI Assistant')}{' '}
          {msg.timeStr && `· ${msg.timeStr}`}
        </div>
        {/* 提问侧多一层：气泡左边是**发送态槽**（灰圈 → 淡出 / 红叹号），失败原因贴在气泡下方。
            槽宽恒定 ⇒ 图标出现与淡出都不让气泡左右弹一下；`.userBubbleColumn` 的 85% 上限对着
            **宽度确定**的 `.userBubbleRow`（100% of 消息体），避免百分比落在收缩容器上算不准。 */}
        <div className={isUser ? styles.userBubbleRow : undefined}>
          {isUser && send && (
            <span className={styles.sendSlot}>
              {send.state === 'failed' ? (
                <button
                  type="button"
                  className={styles.sendFailed}
                  onClick={() => onRetry?.(msg.id)}
                  // title 只是桌面端的补充：触屏没有 hover，原因同时内联在气泡下方
                  title={send.reason ?? '发送失败，点此重试'}
                >
                  {/* 就一个感叹号：lucide 没有**无外壳**的「!」字形（全是圆圈 / 三角 / 八角包一个），
                      而带外壳的那个在这种字号下基本只剩一个圈 */}
                  !
                </button>
              ) : (
                <Loader2 size={15} className={send.state === 'sending' ? 'animate-spin' : styles.sendAccepted} />
              )}
            </span>
          )}
          <div className={isUser ? styles.userBubbleColumn : undefined}>
            <div
              className={`${styles.bubble} ${
                isSystem ? styles.systemNotice : isUser ? styles.userBubble : styles.assistantBubble
              }`}
            >
              {streamStatus && <div className={styles.streamStatus}>{streamStatus}</div>}

              {answerSegments ? (
                answerSegments.map((segment) =>
                  segment.kind === 'text' ? (
                    // 用 Fragment 而不是包一层 div：markdown 元素因此仍是 `.bubble` 的**直接子节点**，
                    // 现有的 `.bubble p` / `.assistantBubble h2` 这些后代排版规则一条都不用改。
                    <React.Fragment key={segment.key}>
                      <AnswerMarkdown text={segment.text} />
                      {isGenerating && isLast && segment.key === trailingTextSegmentKey && (
                        <span className={styles.caret} />
                      )}
                    </React.Fragment>
                  ) : segment.kind === 'thinking' ? (
                    <AskThinkingBlock
                      key={segment.key}
                      step={segment.step}
                      text={segment.text}
                      isLatestBlock={segment.isLatestBlock}
                      isLastReasoningBlock={segment.isLastReasoningBlock}
                      startedAt={segment.startedAt}
                      finishedAt={segment.finishedAt}
                    />
                  ) : (
                    <AskStepBlock key={segment.key} step={segment.step} />
                  ),
                )
              ) : (
                <>
                  <AnswerMarkdown text={msg.content} />

                  {/* 生成中光标闪烁 */}
                  {isGenerating && isLast && <span className={styles.caret} />}
                </>
              )}

              {/* 引用行（只有提问侧有）：**这一轮**问的是哪一段。渲染与交互都在共享组件
                  `AskQuoteLine` 里 —— 输入框上方的「待发选区」用的是同一份实现。 */}
              {selectionQuote && (
                <AskQuoteLine
                  quote={selectionQuote}
                  heading={selectionHeading}
                  onNavigateHeading={onNavigateHeading}
                  className={styles.bubbleQuote}
                />
              )}

              {/* 终局徽标：互斥、语义不同 —— 中断是用户停的、未完成是没兜住、截断是上限、失败是上游/预算。
                  `outcome` / `errorCode` 只可能来自助手行（上面的收窄保证），所以不必再判角色。 */}
              {outcome === 'aborted' && <div className={styles.abortedBadge}>已中断</div>}
              {outcome === 'running' && <div className={styles.runningBadge}>进行中</div>}
              {outcome === 'interrupted' && <div className={styles.unfinishedBadge}>未完成</div>}
              {errorCode === 'length_truncated' && <div className={styles.truncatedBadge}>回答被截断</div>}
              {/* 墙钟上界到点（P0-20 前置）：回答可能只有一半 —— 与「截断」分开写，
                  因为它不是我们设的输出上限造成的，而是上游在时限内没答完 */}
              {errorCode === 'timeout' && <div className={styles.timeoutBadge}>上游超时，回答可能不完整</div>}
              {/* 刷新后能看到的失败态：live 时错误文案只 append 在本地 content 里，不落库；
                  这里按 `turn/end.errorCode` 重建一句短提示，别让空回答只剩一个模型名 */}
              {failureLabel && (
                <div className={styles.failedBadge} title={errorCode ?? undefined}>
                  {failureLabel}
                </div>
              )}

              {/* 回答自己的账：产出 token + 真实墙钟。静音行、不描边 ——
                  描边那套语法留给「回答之外的层」（思考 / 工具块），别起第三种。 */}
              {answerMetrics && (
                <div className={styles.answerMetrics} title={answerMetrics.title}>
                  {answerMetrics.estimated ? '≈' : ''}
                  {answerMetrics.bodyTokens.toLocaleString()} token
                  {answerMetrics.elapsedMs !== null && ` · ${formatElapsed(answerMetrics.elapsedMs)}`}
                </div>
              )}

              {/* 助手侧**不再**挂「§ 定位依据」chip：同一份信息现在长在**提问**上（气泡内的引用行），
                  一处就够 —— 而它本来就属于提问（这个回答是被哪段选区问出来的），不属于回答。 */}
            </div>
            {/* 失败原因：贴在提问气泡下方一行（红叹号自己带 title 只够桌面端用） */}
            {send?.state === 'failed' && send.reason && (
              <div className={styles.sendFailureReason}>{send.reason}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
