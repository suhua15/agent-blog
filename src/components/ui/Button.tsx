import type { ReactNode } from "react";
import { cn } from '@/lib/utils/classNames';
import styles from "./Button.module.css";

interface ButtonProps {
  variant?: "primary" | "ghost" | "danger";
  href?: string;
  className?: string;
  onClick?: () => void;
  children: ReactNode;
}

/** 按钮基元：href 存在渲染 <a>，否则渲染 <button> */
export default function Button({ variant = "ghost", href, className, onClick, children }: ButtonProps) {
  const cls = cn(styles.btn, variant === "primary" && styles.primary, variant === "danger" && styles.danger, className);
  if (href) {
    return (
      <a href={href} className={cls} onClick={onClick}>
        {children}
      </a>
    );
  }
  return (
    <button type="button" className={cls} onClick={onClick}>
      {children}
    </button>
  );
}
