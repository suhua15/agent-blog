/**
 * 提示词管道：把整段提示词拆成若干个可独立组合的管道函数，由 `PromptBuilder` 决定取哪些、什么顺序、怎么拼。
 * 「有哪些段、什么顺序」因此从代码阅读顺序里解放出来、变成一份数据（管道数组）—— 加一段 = 加一个函数 + 数组加一项。
 * ⚠️ 管道是纯函数（只读上下文），顺序即阅读顺序；系统提示词在一个会话内必须逐字节稳定（前缀缓存）。
 */

/**
 * 一段提示词：读上下文、产出文本。
 * 返回 `null` / 空串 / 纯空白 = 本管道**不出内容**（`build` 跳过它，不留下多余分隔符）。
 */
export type PromptPipe<T> = (context: T) => string | null;

/** 提示词构建器：按注册顺序执行管道，滤掉空产出后以空行拼接 */
export class PromptBuilder<T> {
  private readonly pipes: PromptPipe<T>[] = [];
  private readonly context: T;

  constructor(context: T) {
    this.context = context;
  }

  /** 注册一个管道；执行顺序 = 注册顺序 */
  pipe(pipe: PromptPipe<T>): this {
    this.pipes.push(pipe);
    return this;
  }

  /** 逐个执行管道并拼接：只收非空产出，段间用空行（`\n\n`）分隔 */
  build(): string {
    const sections: string[] = [];
    for (const pipe of this.pipes) {
      const section = pipe(this.context);
      if (section && section.trim()) {
        sections.push(section);
      }
    }
    return sections.join('\n\n');
  }
}
