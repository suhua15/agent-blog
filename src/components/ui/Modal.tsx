'use client';
// 通用弹窗基元：遮罩 + 终端风对话框（标题栏 / 关闭钮 / 正文 / 底栏按钮）
// 统一后台各管理模块的确认类与表单类弹窗；标题前的 `$ ` 前缀由 CSS ::before 自动添加，title 不要自带 `$ `
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import Spinner from './Spinner';
import styles from './Modal.module.css';

interface ModalProps {
  /** 是否展示弹窗 */
  open: boolean;
  /** 关闭回调：点遮罩、按 Esc、点关闭钮 / 取消钮都会触发 */
  onClose: () => void;
  /** 标题文本（`$ ` 前缀自动添加，不要再写 `$ `） */
  title: ReactNode;
  /** 正文内容 */
  children?: ReactNode;
  /** 取消钮文案，默认「取消」 */
  cancelText?: string;
  /** 确认钮文案，默认「确认」 */
  confirmText?: string;
  /** 确认钮配色：primary 鎏金 / danger 红色，默认 primary */
  confirmVariant?: 'primary' | 'danger';
  /** 提交中状态：取消与确认钮一并禁用（原各弹窗 submitting 时的行为） */
  disabled?: boolean;
  /** 是否处于加载/提交中状态（显示转圈动画并禁用） */
  loading?: boolean;
  /** 确认钮点击回调 */
  onConfirm?: () => void;
  /** 完全自定义底栏；传入后忽略标准取消 / 确认钮 */
  footer?: ReactNode;
}

function ModalRoot({
  open,
  onClose,
  title,
  children,
  cancelText = '取消',
  confirmText = '确认',
  confirmVariant = 'primary',
  disabled = false,
  loading = false,
  onConfirm,
  footer,
}: ModalProps) {
  if (!open) return null;

  const isBusy = disabled || loading;

  return (
    <div className={styles.modalMask} onClick={onClose}>
      <div
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
        }}
      >
        <div className={styles.modalHead}>
          <span className={styles.modalTitle}>{title}</span>
          <button type="button" className={styles.modalClose} onClick={onClose} title="关闭" aria-label="关闭" disabled={isBusy}>
            <X size={16} strokeWidth={2} />
          </button>
        </div>

        <div className={styles.modalBody}>{children}</div>

        <div className={styles.modalFooter}>
          {footer ?? (
            <>
              <button
                type="button"
                className={cn(styles.modalButton, styles.modalGhost)}
                onClick={onClose}
                disabled={isBusy}
              >
                {cancelText}
              </button>
              <button
                type="button"
                className={cn(
                  styles.modalButton,
                  confirmVariant === 'danger' ? styles.modalDanger : styles.modalPrimary,
                )}
                onClick={onConfirm}
                disabled={isBusy}
              >
                {loading && <Spinner size={13} />}
                {confirmText}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** 正文首行说明文字（13px，底部留白） */
function ModalDescription({ children }: { children: ReactNode }) {
  return <p className={styles.modalDescription}>{children}</p>;
}

/** 说明文字中的高亮目标（鎏金加粗，如用户名 / 文章名） */
function ModalHighlight({ children }: { children: ReactNode }) {
  return <span className={styles.targetHighlight}>{children}</span>;
}

/** 正文底部提示条（灰色小字 + 左侧鎏金竖线） */
function ModalHint({ children }: { children: ReactNode }) {
  return <div className={styles.modalHint}>{children}</div>;
}

const Modal = Object.assign(ModalRoot, {
  Description: ModalDescription,
  Highlight: ModalHighlight,
  Hint: ModalHint,
});

export default Modal;
