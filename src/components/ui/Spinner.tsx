import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import styles from './Spinner.module.css';

interface SpinnerProps {
  size?: number;
  className?: string;
}

/** 通用转圈 Loading 图标：基于 lucide-react 的 Loader2 + 旋转动画 */
export default function Spinner({ size = 14, className }: SpinnerProps) {
  return <Loader2 size={size} className={cn(styles.spinner, className)} />;
}
