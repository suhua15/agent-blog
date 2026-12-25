'use client';
// 表格行列操作层（语雀式）：悬停行/列时在左侧与上方浮出「＋」→ 在其后插入一行/列；
// 点击空白条 → 选中整行/整列 → 同一位置换成垃圾桶。只挂在后台编辑器，前台阅读器不装。

import { Plugin, TextSelection } from '@milkdown/kit/prose/state';
import type { Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { ResolvedPos } from '@milkdown/kit/prose/model';
import {
  CellSelection,
  TableMap,
  addColumn,
  addRow,
  deleteColumn,
  deleteRow,
  deleteTable,
  selectedRect,
} from '@milkdown/kit/prose/tables';
import type { TableRect } from '@milkdown/kit/prose/tables';
import styles from './tableControls.module.css';

// 行条宽度正好吃掉 .editor 的 16px 左内边距；列条高度借表格 26px 的上外边距
const ROW_GUTTER_WIDTH = 16;
const COLUMN_GUTTER_HEIGHT = 20;
const COLUMN_GUTTER_GAP = 3;

type Axis = 'row' | 'column';
type LineAction = 'add' | 'delete';

interface HoverTarget {
  tableElement: HTMLTableElement;
  row: number | null;
  column: number | null;
}

interface LineSelection {
  axis: Axis;
  /** 垃圾桶挂在哪一行/列上（多行选中时取选区首行） */
  index: number;
  deletable: boolean;
}

/** 向上遍历祖先找最近的 table 深度；不在表格里返回 -1 */
function findTableDepth($position: ResolvedPos): number {
  for (let depth = $position.depth; depth >= 0; depth--) {
    if ($position.node(depth).type.name === 'table') return depth;
  }
  return -1;
}

/** 取表格的文档位置信息；行/列增删都靠它算偏移 */
function findTableRect(view: EditorView, tableElement: HTMLTableElement): TableRect | null {
  const anchorElement = tableElement.rows[0]?.cells[0] ?? tableElement;
  let insidePosition: number;
  try {
    insidePosition = view.posAtDOM(anchorElement, 0);
  } catch {
    return null;
  }

  const $position = view.state.doc.resolve(insidePosition);
  const depth = findTableDepth($position);
  if (depth < 0) return null;

  const table = $position.node(depth);
  const map = TableMap.get(table);
  return {
    map,
    table,
    tableStart: $position.start(depth),
    left: 0,
    right: map.width,
    top: 0,
    bottom: map.height,
  };
}

/** 量某一行 / 某一列的屏幕矩形（列以首行单元格为准） */
function measureLine(tableElement: HTMLTableElement, axis: Axis, index: number): DOMRect | null {
  if (axis === 'row') {
    const row = tableElement.rows[index];
    return row ? row.getBoundingClientRect() : null;
  }
  const cell = tableElement.rows[0]?.cells[index];
  return cell ? cell.getBoundingClientRect() : null;
}

/** 指针纵向落在哪一行；不在任何一行里返回 -1 */
function findRowIndex(tableElement: HTMLTableElement, clientY: number): number {
  const { rows } = tableElement;
  for (let index = 0; index < rows.length; index++) {
    const rect = rows[index].getBoundingClientRect();
    if (clientY >= rect.top && clientY <= rect.bottom) return index;
  }
  return -1;
}

/** 指针横向落在哪一列（按首行单元格量）；不在任何一列里返回 -1 */
function findColumnIndex(tableElement: HTMLTableElement, clientX: number): number {
  const cells = tableElement.rows[0]?.cells;
  if (!cells) return -1;
  for (let index = 0; index < cells.length; index++) {
    const rect = cells[index].getBoundingClientRect();
    if (clientX >= rect.left && clientX <= rect.right) return index;
  }
  return -1;
}

/** 解析指针落在哪张表格的哪一行 / 哪一列（行列各自独立，可只命中一个） */
function resolveHover(view: EditorView, clientX: number, clientY: number): HoverTarget | null {
  for (const tableElement of view.dom.querySelectorAll('table')) {
    const rect = tableElement.getBoundingClientRect();
    const nearTableX = clientX >= rect.left - ROW_GUTTER_WIDTH && clientX <= rect.right;
    const nearTableY = clientY >= rect.top - COLUMN_GUTTER_HEIGHT - COLUMN_GUTTER_GAP && clientY <= rect.bottom;
    if (!nearTableX || !nearTableY) continue;

    const row = findRowIndex(tableElement, clientY);
    const column = findColumnIndex(tableElement, clientX);
    if (row < 0 && column < 0) continue;
    return { tableElement, row: row >= 0 ? row : null, column: column >= 0 ? column : null };
  }
  return null;
}

/**
 * 能否删掉这个整行/整列选区
 * schema 要求表格 = 表头行 + 至少一行正文，所以含表头或删完只剩表头都不行
 */
function canDeleteLine(rect: TableRect, rowsSelected: boolean): boolean {
  const allRows = rect.top === 0 && rect.bottom === rect.map.height;
  if (!rowsSelected || allRows) return true;
  if (rect.top === 0) return false;
  return rect.map.height - (rect.bottom - rect.top) >= 2;
}

/** 当前选区若是整行 / 整列，返回它的轴、按钮下标与能否删除 */
function readLineSelection(view: EditorView, tableElement: HTMLTableElement): LineSelection | null {
  const { selection } = view.state;
  if (!(selection instanceof CellSelection)) return null;

  const rowsSelected = selection.isRowSelection();
  const columnsSelected = selection.isColSelection();
  if (rowsSelected === columnsSelected) return null;

  const $anchorCell = selection.$anchorCell;
  const depth = findTableDepth($anchorCell);
  if (depth < 0) return null;
  if (view.nodeDOM($anchorCell.before(depth)) !== tableElement) return null;

  const rect = selectedRect(view.state);
  return {
    axis: rowsSelected ? 'row' : 'column',
    index: rowsSelected ? rect.top : rect.left,
    deletable: canDeleteLine(rect, rowsSelected),
  };
}

/** 按钮文案：同时作 aria-label 与原生 tooltip */
function resolveGutterTitle(axis: Axis, action: LineAction, enabled: boolean): string {
  if (action === 'add') return axis === 'row' ? '在下方插入一行' : '在右侧插入一列';
  if (!enabled) return '至少要保留表头与一行正文';
  return axis === 'row' ? '删除该行' : '删除该列';
}

/** 事件绑定到滚动容器上：表格左/上方的空白条也在它的范围内 */
function findHoverRoot(view: EditorView): HTMLElement {
  let element = view.dom.parentElement;
  while (element) {
    const { overflowY } = getComputedStyle(element);
    if (overflowY === 'auto' || overflowY === 'scroll') return element;
    element = element.parentElement;
  }
  return view.dom.parentElement ?? view.dom;
}

class TableControls {
  private readonly view: EditorView;
  private readonly overlay: HTMLDivElement;
  private readonly hoverRoot: HTMLElement;
  private readonly gutters = new Map<string, HTMLDivElement>();
  private hover: HoverTarget | null = null;
  private pointer: { clientX: number; clientY: number } | null = null;

  constructor(view: EditorView) {
    this.view = view;
    this.overlay = document.createElement('div');
    this.overlay.className = styles.overlay;
    (view.dom.parentElement ?? document.body).appendChild(this.overlay);
    this.hoverRoot = findHoverRoot(view);
    this.hoverRoot.addEventListener('pointermove', this.handlePointerMove);
    this.hoverRoot.addEventListener('pointerleave', this.handlePointerLeave);
  }

  /** 文档/选区变化后重算几何：行高与行列数都可能已变 */
  update(): void {
    if (this.hover && this.pointer) {
      this.hover = resolveHover(this.view, this.pointer.clientX, this.pointer.clientY);
    }
    this.render();
  }

  destroy(): void {
    this.hoverRoot.removeEventListener('pointermove', this.handlePointerMove);
    this.hoverRoot.removeEventListener('pointerleave', this.handlePointerLeave);
    this.clearGutters();
    this.overlay.remove();
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    this.pointer = { clientX: event.clientX, clientY: event.clientY };
    this.hover = resolveHover(this.view, event.clientX, event.clientY);
    this.render();
  };

  private readonly handlePointerLeave = (): void => {
    this.pointer = null;
    this.hover = null;
    this.render();
  };

  /** 当前操作的表格：优先指针所在的那张，其次选区所在的那张 */
  private activeTableElement(): HTMLTableElement | null {
    if (this.hover) return this.hover.tableElement;

    const { selection } = this.view.state;
    if (!(selection instanceof CellSelection)) return null;
    const $anchorCell = selection.$anchorCell;
    const depth = findTableDepth($anchorCell);
    if (depth < 0) return null;

    const tableNode = this.view.nodeDOM($anchorCell.before(depth));
    return tableNode instanceof HTMLTableElement && tableNode.isConnected ? tableNode : null;
  }

  /** 重画悬浮层：选中的行/列只挂垃圾桶，悬停的行/列挂「＋」 */
  private render(): void {
    const tableElement = this.activeTableElement();
    if (!tableElement || !tableElement.isConnected) {
      this.clearGutters();
      return;
    }

    const lineSelection = readLineSelection(this.view, tableElement);
    const hoveredRow = this.hover?.row ?? null;
    const hoveredColumn = this.hover?.column ?? null;
    const selectedRow = lineSelection?.axis === 'row' ? lineSelection.index : null;
    const selectedColumn = lineSelection?.axis === 'column' ? lineSelection.index : null;

    const origin = this.overlay.getBoundingClientRect();
    const kept = new Set<string>();
    if (lineSelection) {
      this.placeGutter(kept, tableElement, lineSelection.axis, lineSelection.index, 'delete', lineSelection.deletable, origin);
    }
    if (hoveredRow !== null && hoveredRow !== selectedRow) {
      this.placeGutter(kept, tableElement, 'row', hoveredRow, 'add', true, origin);
    }
    if (hoveredColumn !== null && hoveredColumn !== selectedColumn) {
      this.placeGutter(kept, tableElement, 'column', hoveredColumn, 'add', true, origin);
    }

    for (const [key, gutter] of this.gutters) {
      if (kept.has(key)) continue;
      gutter.remove();
      this.gutters.delete(key);
    }
  }

  private clearGutters(): void {
    for (const gutter of this.gutters.values()) gutter.remove();
    this.gutters.clear();
  }

  /** 摆放一条空白条：key 相同就复用同一个 DOM，只改坐标与按钮态 */
  private placeGutter(
    kept: Set<string>,
    tableElement: HTMLTableElement,
    axis: Axis,
    index: number,
    action: LineAction,
    enabled: boolean,
    origin: DOMRect,
  ): void {
    const lineRect = measureLine(tableElement, axis, index);
    if (!lineRect) return;

    const key = `${axis}:${index}:${action}`;
    kept.add(key);
    const gutter = this.gutters.get(key) ?? this.createGutter(axis, index, action);
    this.gutters.set(key, gutter);

    if (axis === 'row') {
      gutter.style.left = `${lineRect.left - origin.left - ROW_GUTTER_WIDTH}px`;
      gutter.style.top = `${lineRect.top - origin.top}px`;
      gutter.style.width = `${ROW_GUTTER_WIDTH}px`;
      gutter.style.height = `${lineRect.height}px`;
    } else {
      gutter.style.left = `${lineRect.left - origin.left}px`;
      gutter.style.top = `${lineRect.top - origin.top - COLUMN_GUTTER_HEIGHT - COLUMN_GUTTER_GAP}px`;
      gutter.style.width = `${lineRect.width}px`;
      gutter.style.height = `${COLUMN_GUTTER_HEIGHT}px`;
    }

    const button = gutter.children[0] as HTMLButtonElement;
    button.disabled = !enabled;
    button.title = resolveGutterTitle(axis, action, enabled);
    button.setAttribute('aria-label', button.title);

    if (action === 'add') this.placeInsertGuide(gutter.children[1] as HTMLDivElement, lineRect, axis);
  }

  /** 「＋」对应的插入位置提示线：行画在单元格底边，列画在单元格右边（坐标相对所在空白条） */
  private placeInsertGuide(guide: HTMLDivElement, lineRect: DOMRect, axis: Axis): void {
    if (axis === 'row') {
      guide.style.left = `${ROW_GUTTER_WIDTH}px`;
      guide.style.top = `${lineRect.height - 1}px`;
      guide.style.width = `${lineRect.width}px`;
      guide.style.height = '2px';
      return;
    }
    guide.style.left = `${lineRect.width - 1}px`;
    guide.style.top = `${COLUMN_GUTTER_HEIGHT + COLUMN_GUTTER_GAP}px`;
    guide.style.width = '2px';
    guide.style.height = `${lineRect.height}px`;
  }

  /** 建一条空白条：按钮与（插入用的）提示线都在里面；复用由调用方按 key 负责 */
  private createGutter(axis: Axis, index: number, action: LineAction): HTMLDivElement {
    const gutter = document.createElement('div');
    gutter.className = axis === 'row' ? styles.rowGutter : styles.columnGutter;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = styles.actionButton;
    button.dataset.action = action;

    // 按下就不抢焦点：保住编辑器里的选区，否则撤销栈与光标会被打乱
    gutter.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (button.disabled) return;
      if (action === 'add') this.insertLine(axis, index + 1);
      else this.deleteSelectedLine();
    });
    gutter.addEventListener('click', (event) => {
      if (event.target !== gutter) return;
      this.selectLine(axis, index);
    });
    gutter.appendChild(button);

    if (action === 'add') {
      const guide = document.createElement('div');
      guide.className = styles.insertGuide;
      gutter.appendChild(guide);
    }

    this.overlay.appendChild(gutter);
    return gutter;
  }

  /** 在第 index 行 / 列之前插入（index 已由调用方算成「其后插入」） */
  private insertLine(axis: Axis, index: number): void {
    const tableElement = this.activeTableElement();
    if (!tableElement) return;
    const rect = findTableRect(this.view, tableElement);
    if (!rect) return;

    const transaction = this.view.state.tr;
    if (axis === 'row') addRow(transaction, rect, index);
    else addColumn(transaction, rect, index);
    this.view.dispatch(transaction);
  }

  /** 把整行 / 整列设为单元格选区；高亮由 prosemirror-tables 的 selectedCell 装饰渲染 */
  private selectLine(axis: Axis, index: number): void {
    const tableElement = this.activeTableElement();
    if (!tableElement) return;
    const rect = findTableRect(this.view, tableElement);
    if (!rect) return;

    const { map, table, tableStart } = rect;
    const firstOffset = map.positionAt(axis === 'row' ? index : 0, axis === 'row' ? 0 : index, table);
    const lastOffset = map.positionAt(
      axis === 'row' ? index : map.height - 1,
      axis === 'row' ? map.width - 1 : index,
      table,
    );
    const { doc } = this.view.state;
    const $firstCell = doc.resolve(tableStart + firstOffset);
    const $lastCell = doc.resolve(tableStart + lastOffset);
    const selection =
      axis === 'row' ? CellSelection.rowSelection($lastCell, $firstCell) : CellSelection.colSelection($lastCell, $firstCell);
    this.view.dispatch(this.view.state.tr.setSelection(selection));
  }

  /** 删掉选区覆盖的整行/整列；覆盖整张表时连表删除 */
  private deleteSelectedLine(): void {
    const state = this.view.state;
    const { selection } = state;
    if (!(selection instanceof CellSelection)) return;

    const rect = selectedRect(state);
    const rowsSelected = selection.isRowSelection();
    if (!canDeleteLine(rect, rowsSelected)) return;

    // 删完把选区收回邻近单元格：留着 CellSelection 会映射到相邻行/列继续高亮
    const apply = (transaction: Transaction) => {
      transaction.setSelection(TextSelection.near(transaction.selection.$head, 1));
      this.view.dispatch(transaction);
    };
    const allRows = rect.top === 0 && rect.bottom === rect.map.height;
    const allColumns = rect.left === 0 && rect.right === rect.map.width;
    if (rowsSelected) {
      if (allRows) deleteTable(state, apply);
      else deleteRow(state, apply);
      return;
    }
    if (allColumns) deleteTable(state, apply);
    else deleteColumn(state, apply);
  }
}

/** 表格行列操作插件：一个插件视图搞定指针命中、悬浮层与事务派发 */
export function createTableControlsPlugin(): Plugin {
  return new Plugin({
    view: (view) => new TableControls(view),
  });
}
