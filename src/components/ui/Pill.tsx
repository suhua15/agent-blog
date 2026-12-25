import type { ReactNode } from "react";
import { cn } from '@/lib/utils/classNames';
import styles from "./Pill.module.css";

interface PillProps {
  variant?: "default" | "gold" | "pending" | "danger";
  className?: string;
  children: ReactNode;
}

/** 标签/状态徽章基元 */
export default function Pill({ variant = "default", className, children }: PillProps) {
  return (
    <span className={cn(styles.pill, variant !== "default" && styles[variant], className)}>
      {children}
    </span>
  );
}
