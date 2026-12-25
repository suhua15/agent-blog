import { LEAD_SECTION_LABEL } from '@/agent/tool/shared/contract';

export interface HeadingPathSection {
  level: number;
  heading: string;
}

/**
 * 按文档顺序为每节生成面包屑。空小节也入栈：`三、边说边做` 没有正文，
 * 但它的 H3 子节要靠它当父级。
 */
export function buildHeadingPaths(sections: readonly HeadingPathSection[]): string[] {
  const stack: HeadingPathSection[] = [];

  return sections.map((section) => {
    if (section.level === 0) return LEAD_SECTION_LABEL;

    // 栈顶元素层级不比当前小，出栈
    while (stack.length > 0 && stack[stack.length - 1].level >= section.level) {
      stack.pop();
    }
    stack.push(section);
    return stack.map((item) => item.heading).join(' > ');
  });
}
