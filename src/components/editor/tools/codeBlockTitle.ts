'use client';
// 代码块左上角标题管理：
// 1. Markdown 标题清洗与合成（Transparent Title Extraction & Injection）
//    - 确保输入到 Milkdown 内部的 node.attrs.language 永远是纯净的语言名（如 "typescript"）
//    - 彻底解决由于拼接 title 导致 CodeMirror 找不到语言解析器而高亮失效的问题
//    - 右上角回显纯净语言名，左上角渲染独立的文件名/标题
// 2. 左上角 DOM 标题组件挂载：
//    - 编辑态：可交互输入框，输入时实时触发 Markdown 同步，拦截回车与空格冒泡
//    - 预览态：只读文本标签，不可编辑

/**
 * 从代码块 info 字符串解析出语言与标题
 * 例如 "typescript title=\"App.tsx\"" -> language: "typescript", title: "App.tsx"
 */
export function parseCodeBlockInfo(info: string | null | undefined): { language: string; title: string } {
  if (!info) {
    return { language: '', title: '' };
  }

  const trimmedInfo = info.trim();
  // 匹配 title="..." 或 title='...'
  const titleQuotedMatch = trimmedInfo.match(/title=(["'])(.*?)\1/);
  if (titleQuotedMatch) {
    const title = titleQuotedMatch[2] ?? '';
    const language = trimmedInfo.replace(/title=(["'])(.*?)\1/, '').trim();
    return { language, title };
  }

  // 匹配形如 typescript:App.tsx 的紧凑写法
  const colonMatch = trimmedInfo.match(/^([a-zA-Z0-9_-]+):([^\s]+)$/);
  if (colonMatch) {
    return {
      language: colonMatch[1] ?? '',
      title: colonMatch[2] ?? '',
    };
  }

  return { language: trimmedInfo, title: '' };
}

/**
 * 组装纯语言名与标题为标准的 Markdown fence info 字符串
 */
export function formatCodeBlockInfo(language: string, title: string): string {
  const cleanLanguage = language.trim();
  const cleanTitle = title.trim();

  if (!cleanTitle) {
    return cleanLanguage;
  }

  if (!cleanLanguage) {
    return `title="${cleanTitle}"`;
  }

  return `${cleanLanguage} title="${cleanTitle}"`;
}

/**
 * 从原始 Markdown 文本中提取所有代码块的标题，并返回清洗后的纯净 Markdown
 * 保证传入 Milkdown 的代码块只有纯粹的语言标识，高亮 100% 正常
 */
export function extractCodeBlockTitles(markdown: string): {
  cleanMarkdown: string;
  titles: string[];
} {
  const titles: string[] = [];
  let inCodeBlock = false;
  let codeBlockFenceChar = '';
  let codeBlockFenceLength = 0;

  const lines = markdown.split('\n');
  const cleanLines = lines.map((line) => {
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (!fenceMatch) {
      return line;
    }

    const indent = fenceMatch[1];
    const fence = fenceMatch[2];
    const info = fenceMatch[3];
    const fenceChar = fence[0];
    const fenceLength = fence.length;

    if (!inCodeBlock) {
      // 代码块起始 fence
      inCodeBlock = true;
      codeBlockFenceChar = fenceChar;
      codeBlockFenceLength = fenceLength;

      const parsed = parseCodeBlockInfo(info);
      titles.push(parsed.title);

      const cleanInfo = parsed.language ? ` ${parsed.language}` : '';
      return `${indent}${fence}${cleanInfo}`;
    }

    // 检查是否为闭合 fence
    if (fenceChar === codeBlockFenceChar && fenceLength >= codeBlockFenceLength && !info.trim()) {
      inCodeBlock = false;
      codeBlockFenceChar = '';
      codeBlockFenceLength = 0;
      return line;
    }

    return line;
  });

  return {
    cleanMarkdown: cleanLines.join('\n'),
    titles,
  };
}

/**
 * 将标题列表按照顺序注入回纯净 Markdown 的代码块中，用于保存到数据库
 */
export function injectCodeBlockTitles(cleanMarkdown: string, titles: string[]): string {
  let inCodeBlock = false;
  let codeBlockFenceChar = '';
  let codeBlockFenceLength = 0;
  let codeBlockIndex = 0;

  const lines = cleanMarkdown.split('\n');
  const injectedLines = lines.map((line) => {
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (!fenceMatch) {
      return line;
    }

    const indent = fenceMatch[1];
    const fence = fenceMatch[2];
    const info = fenceMatch[3];
    const fenceChar = fence[0];
    const fenceLength = fence.length;

    if (!inCodeBlock) {
      inCodeBlock = true;
      codeBlockFenceChar = fenceChar;
      codeBlockFenceLength = fenceLength;

      const currentTitle = titles[codeBlockIndex] ?? '';
      codeBlockIndex += 1;

      const parsed = parseCodeBlockInfo(info);
      const combinedInfo = formatCodeBlockInfo(parsed.language, currentTitle);
      const outputInfo = combinedInfo ? ` ${combinedInfo}` : '';
      return `${indent}${fence}${outputInfo}`;
    }

    // 检查是否为闭合 fence
    if (fenceChar === codeBlockFenceChar && fenceLength >= codeBlockFenceLength && !info.trim()) {
      inCodeBlock = false;
      codeBlockFenceChar = '';
      codeBlockFenceLength = 0;
      return line;
    }

    return line;
  });

  return injectedLines.join('\n');
}

const TITLE_CONTAINER_CLASS_NAME = 'code-block-title-container';
const TITLE_INPUT_CLASS_NAME = 'code-block-title-input';
const TITLE_LABEL_CLASS_NAME = 'code-block-title-label';
const TITLE_ICON_CLASS_NAME = 'code-block-title-icon';

/**
 * 实时从容器 DOM 中，按照实际物理顺序直接提取所有代码块输入框里的标题
 */
export function getDomCodeBlockTitles(containerElement: HTMLElement): string[] {
  const codeBlockElements = containerElement.querySelectorAll<HTMLElement>('.milkdown-code-block');
  return Array.from(codeBlockElements).map((codeBlockElement) => {
    // 优先读取编辑态 input，其次读取只读态 label
    const inputElement = codeBlockElement.querySelector<HTMLInputElement>(
      `.${TITLE_INPUT_CLASS_NAME}, .${TITLE_LABEL_CLASS_NAME}`,
    );
    return inputElement ? inputElement.value : '';
  });
}

interface CodeBlockTitleObserverOptions {
  containerElement: HTMLElement;
  isReadOnly: boolean;
  initialTitles?: string[];
  onTitleChange?: (allTitles: string[]) => void;
}

/**
 * 挂载并同步编辑器容器内的所有代码块左上角标题组件
 */
export function registerCodeBlockTitleObserver({
  containerElement,
  isReadOnly,
  initialTitles = [],
  onTitleChange,
}: CodeBlockTitleObserverOptions): {
  disconnect: () => void;
  resetInitialTitles: (newTitles: string[]) => void;
} {
  // 维护待初始化的标题队列（仅用于初次挂载时按序消费）
  let pendingInitialTitles = [...initialTitles];

  function syncTitles() {
    const codeBlockElements = containerElement.querySelectorAll<HTMLElement>('.milkdown-code-block');

    codeBlockElements.forEach((codeBlockElement) => {
      const toolsBar = codeBlockElement.querySelector<HTMLElement>('.tools');
      if (!toolsBar) return;

      let titleWrapper = toolsBar.querySelector<HTMLElement>(`.${TITLE_CONTAINER_CLASS_NAME}`);

      if (isReadOnly) {
        // 前台预览模式：如果没有自定义标题，则不渲染左侧任何内容
        let targetTitle = '';
        if (!titleWrapper) {
          targetTitle = (pendingInitialTitles.shift() ?? '').trim();
        } else {
          const inputElement = titleWrapper.querySelector<HTMLInputElement>(`.${TITLE_LABEL_CLASS_NAME}`);
          targetTitle = inputElement ? inputElement.value.trim() : '';
        }

        if (!targetTitle) {
          if (titleWrapper) {
            titleWrapper.remove();
          }
          return;
        }

        if (!titleWrapper) {
          titleWrapper = document.createElement('div');
          titleWrapper.className = TITLE_CONTAINER_CLASS_NAME;

          const iconElement = document.createElement('span');
          iconElement.className = TITLE_ICON_CLASS_NAME;
          iconElement.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>`;
          titleWrapper.appendChild(iconElement);

          const inputElement = document.createElement('input');
          inputElement.type = 'text';
          inputElement.readOnly = true;
          inputElement.tabIndex = -1;
          inputElement.className = TITLE_LABEL_CLASS_NAME;
          inputElement.value = targetTitle;

          titleWrapper.appendChild(inputElement);
          toolsBar.insertBefore(titleWrapper, toolsBar.firstChild);
        } else {
          const inputElement = titleWrapper.querySelector<HTMLInputElement>(`.${TITLE_LABEL_CLASS_NAME}`);
          if (inputElement && targetTitle && inputElement.value !== targetTitle) {
            inputElement.value = targetTitle;
          }
        }
        return;
      }

      // 后台编辑态：每个代码块自身的 input 是唯一权威数据源
      if (!titleWrapper) {
        titleWrapper = document.createElement('div');
        titleWrapper.className = TITLE_CONTAINER_CLASS_NAME;

        // 左侧代码文件图标
        const iconElement = document.createElement('span');
        iconElement.className = TITLE_ICON_CLASS_NAME;
        iconElement.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>`;
        titleWrapper.appendChild(iconElement);

        const inputElement = document.createElement('input');
        inputElement.className = TITLE_INPUT_CLASS_NAME;
        inputElement.type = 'text';
        inputElement.placeholder = '代码块名称（可选）...';

        // 关键逻辑：如果是初次初始化挂载，消费 pendingInitialTitles；
        // 如果是在编辑过程中用户新敲回车或点击插入的新代码块，初始值直接为空字符串 ''，
        // 绝对不能拿已有的代码块标题去给新块！
        const initialValue = pendingInitialTitles.shift() ?? '';
        inputElement.value = initialValue;

        // 阻止回车、空格与退格冒泡，避免误触外层 ProseMirror 换行或删除块
        inputElement.addEventListener('keydown', (event: KeyboardEvent) => {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'Backspace') {
            event.stopPropagation();
          }
        });

        // 任何标题输入，立即以 DOM 真实物理顺序提取全量标题并通知外部
        inputElement.addEventListener('input', () => {
          const allTitles = getDomCodeBlockTitles(containerElement);
          onTitleChange?.(allTitles);
        });

        titleWrapper.appendChild(inputElement);
        // 插入到工具栏左侧第一位
        toolsBar.insertBefore(titleWrapper, toolsBar.firstChild);
      }
      // 如果 titleWrapper 已经存在，绝对不要用外部按 index 覆盖它的 value！
      // 它自己的 DOM 节点里用户输入了什么就是什么！
    });
  }

  syncTitles();

  const observer = new MutationObserver(() => {
    syncTitles();
  });

  observer.observe(containerElement, {
    childList: true,
    subtree: true,
  });

  return {
    disconnect: () => {
      observer.disconnect();
    },
    resetInitialTitles: (newTitles: string[]) => {
      pendingInitialTitles = [...newTitles];
      syncTitles();
    },
  };
}
