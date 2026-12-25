'use client';

import React, { useSyncExternalStore } from 'react';
import { CheckCircle2, AlertCircle, Info } from 'lucide-react';
import styles from './Toast.module.css';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastOptions {
  duration?: number;
  type?: ToastType;
}

interface ToastItemData {
  id: string;
  message: string;
  type: ToastType;
  duration: number;
  isLeaving?: boolean;
}

type ToastListener = () => void;

let toastsState: ToastItemData[] = [];
const listeners = new Set<ToastListener>();

function subscribe(listener: ToastListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return toastsState;
}

const emptyToasts: ToastItemData[] = [];
function getServerSnapshot() {
  return emptyToasts;
}

function notifyListeners() {
  listeners.forEach((listener) => listener());
}

function removeToast(id: string) {
  toastsState = toastsState.map((item) => (item.id === id ? { ...item, isLeaving: true } : item));
  notifyListeners();

  setTimeout(() => {
    toastsState = toastsState.filter((item) => item.id !== id);
    notifyListeners();
  }, 220);
}

export const toast = {
  show(message: string, options?: ToastOptions) {
    const id = Math.random().toString(36).substring(2, 9);
    const type = options?.type || 'success';
    const duration = options?.duration ?? 2000;

    const newToast: ToastItemData = {
      id,
      message,
      type,
      duration,
    };

    // 保持最多 3 条通知，避免堆叠过多
    toastsState = [...toastsState.slice(-2), newToast];
    notifyListeners();

    if (duration > 0) {
      setTimeout(() => {
        removeToast(id);
      }, duration);
    }
  },
  success(message: string, options?: Omit<ToastOptions, 'type'>) {
    this.show(message, { ...options, type: 'success' });
  },
  error(message: string, options?: Omit<ToastOptions, 'type'>) {
    this.show(message, { ...options, type: 'error' });
  },
  info(message: string, options?: Omit<ToastOptions, 'type'>) {
    this.show(message, { ...options, type: 'info' });
  },
};

export function ToastContainer() {
  const toasts = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  if (toasts.length === 0) return null;

  return (
    <div className={styles.toastContainer} aria-live="polite">
      {toasts.map((item) => {
        let Icon = CheckCircle2;
        let iconClass = styles.toastIconSuccess;

        if (item.type === 'error') {
          Icon = AlertCircle;
          iconClass = styles.toastIconError;
        } else if (item.type === 'info') {
          Icon = Info;
          iconClass = styles.toastIconInfo;
        }

        return (
          <div
            key={item.id}
            className={`${styles.toastItem}${item.isLeaving ? ` ${styles.toastItemLeaving}` : ''}`}
          >
            <span className={`${styles.toastIcon} ${iconClass}`}>
              <Icon size={16} strokeWidth={2.2} />
            </span>
            <span className={styles.toastMessage}>{item.message}</span>
          </div>
        );
      })}
    </div>
  );
}
