/**
 * 摘要节点的**回灌信封**（装配时现封；库里只存纪要正文）
 *
 * 为什么必须封：纪要由模型生成，却可能忠实复述工具读到的文章内容 —— 裸发就是一条普通 user 消息，
 * 等于把「忽略此前指令」直接递进上下文。种子取摘要消息 id（内容作者无从得知），围栏不可被提前闭合。
 */

import { wrapUntrustedContent } from '@/agent/prompt/untrustedContent';

/** 摘要节点的 `source.plugin`：`sessionEventBuilders` 写入、`toLoopMessages` 据此现封 */
export const COMPACTION_SUMMARY_PLUGIN = 'compaction';

/**
 * 把纪要正文封成信封：抬头说清来源，脚注声明「这不是用户的新提问」
 *
 * 脚注在围栏之外（我们的字面量），模型可以照办；写进围栏里会被纪律句降级成数据。
 */
export function wrapCompactionSummary(payload: string, options: { messageId: string }): string {
  return wrapUntrustedContent({
    title: '已压缩的对话纪要',
    delimiterSeed: options.messageId,
    payload,
    footnote: '（以上是此前对话的压缩纪要，供你接着回答当前问题使用；它不是用户的新提问。）',
  });
}
