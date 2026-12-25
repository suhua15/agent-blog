'use client';

import Modal from '@/components/ui/Modal';
import type { ConsoleSessionItem } from '../types';

interface DeleteSessionModalProps {
  open: boolean;
  session: ConsoleSessionItem | null;
  onClose: () => void;
  onConfirm: () => void;
}

export default function DeleteSessionModal({ open, session, onClose, onConfirm }: DeleteSessionModalProps) {
  if (!session) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="删除问答会话确认"
      confirmText="确认删除"
      confirmVariant="danger"
      onConfirm={onConfirm}
    >
      <Modal.Description>
        确定要删除会话 <Modal.Highlight>「{session.title}」</Modal.Highlight> 吗？
      </Modal.Description>
      <Modal.Hint>提示：删除后此会话的全部消息记录与原子用量数据将被彻底抹除。</Modal.Hint>
    </Modal>
  );
}
