'use client';
import { useEffect, useState } from 'react';
import styles from './Topbar/index.module.css';

function formatTime() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export default function Clock() {
  const [now, setNow] = useState(formatTime);

  useEffect(() => {
    const t = setInterval(() => setNow(formatTime()), 1000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className={styles.clock} suppressHydrationWarning>
      {now}
    </div>
  );
}
