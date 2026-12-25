'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { toast } from './Toast';
import styles from './Pagination.module.css';

export interface PaginationProps {
  /** 当前页（1 起） */
  page: number;
  /** 每页条数（缺省 10）：页数由它和 `total` 算出，取数请求的 `pageSize` 必须同值 */
  pageSize?: number;
  /** 总条数：页码器里显示它，也拿它当「列表变了」的判据 */
  total: number;
  /** 正在加载：两个按钮都禁用（避免连点） */
  isLoading?: boolean;
  /** 切到目标页（取数由调用方负责；越界的值由调用方或这里夹住） */
  onChange: (page: number) => void;
  /** 左键内容：不传就是默认左箭头；传字符串渲染文字，传节点渲染节点 */
  leftArrow?: ReactNode;
  /** 右键内容：不传就是默认右箭头；传字符串渲染文字，传节点渲染节点 */
  rightArrow?: ReactNode;
}

/**
 * 共用页码器：上一页 / 第 N/M 页 / 下一页 + 共 X 条；页数由 `total` 与 `pageSize`（缺省 10 条/页）算出。
 *
 * 【为什么只在「点过翻页」之后比对总数】用户自己新建/删除触发的重取也会让总数变化，那不是这里的职责；
 * 这里要解释的是**翻页途中列表被别人动了**（页内容会重叠或错位）。所以比对的锚点是「用户点了翻页」。
 */
export default function Pagination({
  page,
  pageSize = 10,
  total,
  isLoading = false,
  onChange,
  leftArrow,
  rightArrow,
}: PaginationProps) {
  const lastTotalRef = useRef<number | null>(null);
  const compareNextRef = useRef(false);
  const jumpInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isLoading) return; // 加载中的半拍状态不比对
    const previous = lastTotalRef.current;
    lastTotalRef.current = total;

    if (!compareNextRef.current) return;
    compareNextRef.current = false;
    if (previous === null || previous === total) return;

    const delta = total - previous;
    toast.info(`列表有更新：${delta > 0 ? `总数增加 ${delta} 条` : `总数减少 ${-delta} 条`}`, { duration: 3000 });
  }, [isLoading, total]);

  const safeTotalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const currentPage = Math.min(Math.max(1, page), safeTotalPages);

  function go(targetPage: number) {
    compareNextRef.current = true;
    onChange(targetPage);
  }

  /** 跳转：回车提交。越界一律夹到边界页（输 999 就跳最后一页、输 0 就跳第 1 页），非数字不动 */
  function handleJump(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = jumpInputRef.current?.value ?? '';
    if (jumpInputRef.current) jumpInputRef.current.value = '';

    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return;

    const targetPage = Math.min(Math.max(1, parsed), safeTotalPages);
    if (targetPage !== currentPage) go(targetPage);
  }

  return (
    <nav className={styles.pagination} aria-label="分页">
      <button
        type="button"
        className={styles.stepButton}
        onClick={() => go(currentPage - 1)}
        disabled={isLoading || currentPage <= 1}
        aria-label="上一页"
        title="上一页"
      >
        {leftArrow ?? <ChevronLeft size={14} />}
      </button>

      {/* 中间这组（页码 + 跳转）整体居中；两者贴在一起，不再把跳转框推到右边 */}
      <span className={styles.centerGroup}>
        <span className={styles.status}>
          <span>
            {currentPage}/{safeTotalPages}
          </span>
          <span className={styles.total}>共{total} 条</span>
        </span>

        {/* 只有一页时不出现（没什么可跳的，也省出窄栏的空间） */}
        {safeTotalPages > 1 && (
          <form className={styles.jumpForm} onSubmit={handleJump}>
            <span className={styles.jumpLabel}>跳转</span>
            <input
              ref={jumpInputRef}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              className={styles.jumpInput}
              placeholder={String(currentPage)}
              aria-label="跳转到页码"
              title="输入页码后回车跳转（越界会跳到最近的那一页）"
              onBlur={() => {
                if (jumpInputRef.current) jumpInputRef.current.value = '';
              }}
            />
          </form>
        )}
      </span>

      <button
        type="button"
        className={styles.stepButton}
        onClick={() => go(currentPage + 1)}
        disabled={isLoading || currentPage >= safeTotalPages}
        aria-label="下一页"
        title="下一页"
      >
        {rightArrow ?? <ChevronRight size={14} />}
      </button>
    </nav>
  );
}
