'use client';
// 首页 Hero 打字机轮播：文案来自后台「首页信息管理 → 个人信息」，空数组时整行不渲染
import { useEffect, useState } from 'react';
import styles from './TypedHero.module.css';

export default function TypedHero({ phrases }: { phrases: string[] }) {
  const [pi, setPi] = useState(0); // phrase index，当前短语在数组中的索引
  const [ci, setCi] = useState(0); // char index，当前字符在短语中的索引
  const [deleting, setDeleting] = useState(false); // 是否正在删除字符

  const count = phrases.length;
  // 取模：文案在中途被改短时索引不会越界
  const current = count > 0 ? phrases[pi % count] : '';
  const text = current.slice(0, ci); // 渲染时直接得出，无额外状态

  useEffect(() => {
    if (!current) return;
    const delay = deleting ? 18 : 46;

    // 1. 输入阶段（已输入完成）
    if (!deleting && ci >= current.length) {
      const t = setTimeout(() => {
        setDeleting(true); // ← 延迟 2200ms 后才切换
      }, 2200);
      return () => clearTimeout(t);
    }

    // 2. 删除阶段（已删完）
    if (deleting && ci <= 0) {
      const t = setTimeout(() => {
        setDeleting(false);
        setPi((pi + 1) % count); // 切换到下一个短语
      }, 400);
      return () => clearTimeout(t);
    }

    // 3. 正常步进（输入 or 删除）
    const t = setTimeout(() => {
      setCi((c) => (deleting ? c - 1 : c + 1));
    }, delay);

    return () => clearTimeout(t);
  }, [ci, deleting, pi, current, count]);

  if (count === 0) return null;

  return <span className={styles.tag}>{text}</span>;
}
