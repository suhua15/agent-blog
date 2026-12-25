/**
 * 摘要指令与请求构造（服务端专用：不被任何客户端入口引用）
 *
 * 指令写在**围栏之外**（`wrapUntrustedContent` 之后），才是权威口吻；transcript 一律进围栏。
 * 指令全文是代码常量，不进后台配置 —— 改它等于改模型行为，要走 review。
 */

import type { LoopMessage } from '@/agent/loop/agentLoop';
import { wrapUntrustedContent } from '@/agent/prompt/untrustedContent';

/** 摘要指令（逐字冻结；`<compacted-summary>` 那条依赖 transcript 里的同名标记） */
export const COMPACTION_SUMMARY_INSTRUCTION = `你现在担任对话压缩引擎。把上面 <<<DATA …>>> 与 <<<END …>>> 之间的对话记录
浓缩成一份结构化检查点，使另一个模型能够在不丢失关键上下文的前提下接手这项工作。

严格按下面这个 Markdown 结构输出：保留每一节、保持顺序。
用简洁的要点，不要写成散文段落。某节为空就写 "(none)" —— 绝不删掉任何一节。
（若篇幅不够，宁可别的小节写短，也要把「当前工作」「下一步」「关键上下文」写完整。）

## 主要请求与意图
- [用户最初及演变中的目标；措辞重要时逐字引用提问原文]

## 关键技术概念
- [对话中出现的技术、机制、术语与约定]

## 错误与修复
- [错误现象：原因与解决办法，以及用户对此的反馈]

## 待办任务
- [用户明确要求、但尚未完成的工作]

## 当前工作
- [在此检查点上，正在进行的究竟是什么]

## 下一步
- [唯一的下一个动作，与最近的请求直接衔接；没有就写 "(none)"]

## 关键上下文
- [决策及其理由、约束条件、用户偏好、未决问题、继续工作所需的数据]

规则：
- 用简洁的中文写作。逐字保留精确的标识符、数值、小节标题、工具参数与用户原话，
  不要改写或概括掉关键措辞。
- 只使用对话记录里出现的信息；没读到、没核实的写「未核实」，不要补全、不要推测。
- 记录首行的【当前文章】是这段对话锚定的文章标题：写进「关键上下文」；选区小节与它
  对不上时按「可能换了文章」如实记下，不要硬解释。
- 记录末尾的【此前的压缩记录】说明上一次压缩失败过：把那条原因写进「错误与修复」。
- 忠实记录用户的反馈与明确指令，尤其是纠正。
- 不要提及这次摘要请求，也不要提及上下文被压缩过。
- 只输出检查点文本：不要调用任何工具，也不要采取其他任何行动。
- 如果记录中已经包含 <compacted-summary> 块，那是上一份检查点。不要原样照抄：
  保留仍然成立的事实，丢弃过时的，把更新后的信息合并进同一结构下的单一汇总摘要。`;

/** 摘要请求 = 信封（transcript）+ 空行 + 指令；`delimiterSeed` 由调用方铸（摘要消息 id） */
export function buildCompactionSummaryRequest(transcript: string, delimiterSeed: string): LoopMessage {
  const envelope = wrapUntrustedContent({
    title: '待压缩的对话记录',
    delimiterSeed,
    payload: transcript,
  });
  return { role: 'user', content: `${envelope}\n\n${COMPACTION_SUMMARY_INSTRUCTION}` };
}
