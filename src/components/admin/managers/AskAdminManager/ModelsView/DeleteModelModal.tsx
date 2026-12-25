'use client';

import Modal from '@/components/ui/Modal';

interface DeleteModelModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export default function DeleteModelModal({ open, onClose, onConfirm }: DeleteModelModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="确认删除模型"
      confirmText="确认删除"
      confirmVariant="danger"
      onConfirm={onConfirm}
    >
      <Modal.Description>确定要从免费路由池中彻底删除此模型条目吗？</Modal.Description>
      <Modal.Hint>删除后免费通道将不再分发请求至该模型。</Modal.Hint>
    </Modal>
  );
}
