"use client";
// 滚动显现动画：进入视口后淡入上移
import { useEffect, useRef, type ReactNode } from "react";
import { cn } from '@/lib/utils/classNames';
import styles from "./Reveal.module.css";

export default function Reveal({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        // 回调：当被观察元素进入/离开视口时触发
        entries.forEach((e) => {
          // 遍历所有触发的观察条目
          if (e.isIntersecting) {
            // 元素是否正在进入视口
            e.target.classList.add(styles.in); // 添加动画类名
            io.unobserve(e.target); // 停止观察（动画只触发一次）
          }
        });
      },
      { threshold: 0.1 }, // 阈值：元素 10% 进入视口时触发
    );
    io.observe(el); // 开始观察该元素
    return () => io.disconnect(); // 清理函数：组件卸载时断开观察器
  }, []);

  return (
    <div ref={ref} className={cn(styles.reveal, className)}>
      {children}
    </div>
  );
}
