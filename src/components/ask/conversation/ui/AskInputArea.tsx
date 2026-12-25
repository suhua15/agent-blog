'use client';

import type { ContextUsage } from '@/agent/context/contextUsage';
import AskComposer from '../../dialog/AskComposer';

interface AskInputAreaProps {
  input: string;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  isGenerating: boolean;
  isQuotaExhausted: boolean;
  /**
   * 本轮待发选区的原文（划词后、发送前）
   *
   * 有它就说明「这一问会带上这段引用」：既决定占位文案，也渲染输入框上方那条引用行 ——
   * 一个事实只用一个 prop 表达，不再另开一个 `hasQuote` 布尔（两者必然会不同步）。
   */
  quote?: string;
  /** 待发选区所处的小节（引用行尾 `§` chip） */
  heading?: string | null;
  /** 点引用行尾 `§` chip：跳回文章对应小节 */
  onNavigateHeading?: (heading: string) => void;
  /** 当前上下文用量（发送按钮左侧小圆环的数据源） */
  contextUsage: ContextUsage;
}

/**
 * 【问一问】弹窗的输入区
 *
 * 本身只做一件弹窗专属的事：按当前模式/额度/选区拼出占位文案。
 * 输入框、字数计数、上下文圆环、发送与停止按钮都在公共的 `../../AskComposer` 里，
 * 别在这里再抄一份 —— 要改外观或交互请改那边，好让别处的复用方一起受益。
 */
export default function AskInputArea({
  input,
  onInputChange,
  onSend,
  onStop,
  isGenerating,
  isQuotaExhausted,
  quote,
  heading,
  onNavigateHeading,
  contextUsage,
}: AskInputAreaProps) {
  const placeholder = isQuotaExhausted
    ? '问答额度已用尽，请等待下一周期重置...'
    : quote
      ? '针对选中内容输入追问（Shift + Enter 换行）...'
      : '输入你想了解的问题...';

  return (
    <AskComposer
      value={input}
      onValueChange={onInputChange}
      onSend={onSend}
      onStop={onStop}
      isGenerating={isGenerating}
      placeholder={placeholder}
      contextUsage={contextUsage}
      pendingSelection={quote ? { quote, heading } : undefined}
      onNavigateHeading={onNavigateHeading}
    />
  );
}
