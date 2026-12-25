'use client';
// 折叠块视图：左侧 toggle 按钮 + 内容容器；折叠状态存在节点属性 open 上，视图只负责同步到 DOM
import { $view } from '@milkdown/kit/utils';
import type { EditorView, ViewMutationRecord } from '@milkdown/kit/prose/view';
import { TextSelection } from '@milkdown/kit/prose/state';
import { detailsSchema } from './detailsSchema';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** 画一个右向箭头；展开/收起的旋转交给 CSS，切换时不重建节点 */
function createChevron(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NAMESPACE, 'path');
  path.setAttribute('d', 'M6 3.5 10.5 8 6 12.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function selectionInsideContent(view: EditorView): boolean {
  const { $from } = view.state.selection;
  for (let depth = $from.depth; depth >= 0; depth -= 1) {
    if ($from.node(depth).type.name === 'detailsContent') return true;
  }
  return false;
}

export const detailsView = $view(detailsSchema, () => (node, view, getPos) => {
  let open = Boolean(node.attrs.open);
  const container = document.createElement('div');
  container.className = 'milkdown-details';
  container.dataset.open = String(open);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'milkdown-details-toggle';
  toggle.contentEditable = 'false';
  toggle.setAttribute('aria-label', '展开或收起折叠块');
  toggle.setAttribute('aria-expanded', String(open));
  toggle.append(createChevron());

  // contentDOM 必须覆盖节点的全部子节点：summary 与 content 都由 ProseMirror 渲染进来
  const contentDOM = document.createElement('div');
  container.append(toggle, contentDOM);

  function applyOpen(next: boolean) {
    open = next;
    container.dataset.open = String(next);
    toggle.setAttribute('aria-expanded', String(next));
  }

  // 收起前把光标移回标题，避免选区留在 display:none 的正文里；任何失败都不能阻挡折叠本身
  function leaveBody() {
    try {
      if (!selectionInsideContent(view)) return;
      const position = getPos();
      if (typeof position !== 'number') return;
      const selection = TextSelection.near(view.state.doc.resolve(position + 2));
      view.dispatch(view.state.tr.setSelection(selection));
    } catch {
      // 选区修正失败时仍然继续折叠
    }
  }

  function toggleOpen() {
    const next = !open;
    if (!next) leaveBody();
    const position = getPos();
    if (typeof position !== 'number') {
      applyOpen(next);
      return;
    }
    // 状态写进节点属性：NodeView 即便被重建，update() 也能读回来
    view.dispatch(view.state.tr.setNodeMarkup(position, undefined, { open: next }));
  }

  toggle.addEventListener('click', toggleOpen);
  toggle.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    toggleOpen();
  });

  return {
    dom: container,
    contentDOM,
    update: (nextNode) => {
      applyOpen(Boolean(nextNode.attrs.open));
      return true;
    },
    stopEvent: (event: Event) => toggle.contains(event.target as Node),
    ignoreMutation: (mutation: ViewMutationRecord) => mutation.target === container,
  };
});
