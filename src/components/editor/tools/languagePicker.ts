'use client';
// 代码块语言下拉的键盘导航：上游只绑了 Esc，方向键 / 回车在此捕获阶段补齐，避免漏到 code_block 的退出边界逻辑。

const SEARCH_INPUT_CLASS = 'search-input';
const PICKER_CLASS = 'language-picker';
// 组件自己管理的 data-language 才是可选条目；「未找到语言」那行没有该属性
const ITEM_SELECTOR = '.language-list-item[data-language]';
const HIGHLIGHT_ATTRIBUTE = 'data-keyboard-highlighted';

/** 清掉键盘高亮，返回清空前的条目列表（顺序与视觉顺序一致） */
function clearHighlight(picker: HTMLElement): HTMLElement[] {
  const items = Array.from(picker.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  for (const item of items) item.removeAttribute(HIGHLIGHT_ATTRIBUTE);
  return items;
}

/** 把高亮移动到目标下标并保证它可见；越界时循环回另一端 */
function moveHighlight(picker: HTMLElement, currentIndex: number, step: 1 | -1) {
  const previousItems = clearHighlight(picker);
  const nextIndex =
    currentIndex < 0
      ? step === 1
        ? 0
        : previousItems.length - 1
      : (currentIndex + step + previousItems.length) % previousItems.length;
  const nextItem = previousItems[nextIndex];
  if (!nextItem) return;
  nextItem.setAttribute(HIGHLIGHT_ATTRIBUTE, 'true');
  nextItem.scrollIntoView({ block: 'nearest' });
}

/** 注册语言下拉的键盘导航（↑/↓ 移动、Enter 选中、Esc 只清高亮） */
export function registerLanguagePickerKeyHandler(container: HTMLElement) {
  function resolvePicker(event: Event): HTMLElement | null {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.classList.contains(SEARCH_INPUT_CLASS)) return null;
    const picker = target.closest(`.${PICKER_CLASS}`);
    return picker instanceof HTMLElement ? picker : null;
  }

  function handleKeyDown(event: KeyboardEvent) {
    const picker = resolvePicker(event);
    if (!picker) return;
    const items = Array.from(picker.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
    if (!items.length) return;
    const currentIndex = items.findIndex((item) => item.hasAttribute(HIGHLIGHT_ATTRIBUTE));

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      moveHighlight(picker, currentIndex, event.key === 'ArrowDown' ? 1 : -1);
      return;
    }

    if (event.key === 'Enter') {
      const activeItem = items[currentIndex];
      if (!activeItem) return;
      // 走组件自己的 click 逻辑：选中语言并关闭下拉
      event.preventDefault();
      event.stopPropagation();
      activeItem.click();
      return;
    }

    if (event.key === 'Escape') {
      // 不拦截：上游仍要按 Esc 清空搜索词
      clearHighlight(picker);
    }
  }

  function handleInput(event: Event) {
    const picker = resolvePicker(event);
    if (picker) clearHighlight(picker);
  }

  container.addEventListener('keydown', handleKeyDown, true);
  container.addEventListener('input', handleInput, true);
  return () => {
    container.removeEventListener('keydown', handleKeyDown, true);
    container.removeEventListener('input', handleInput, true);
  };
}
