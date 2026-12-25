'use client';
// 后台页内 tab 栏：视觉与问答看板原有顶栏一致，激活态由调用方持有（这里是纯展示 + 回调）
import type { LucideIcon } from 'lucide-react';
import styles from './TabNav.module.css';

export interface TabNavItem<Key extends string> {
  key: Key;
  label: string;
  icon?: LucideIcon;
}

interface TabNavProps<Key extends string> {
  tabs: TabNavItem<Key>[];
  activeKey: Key;
  onSelect: (key: Key) => void;
}

export default function TabNav<Key extends string>({ tabs, activeKey, onSelect }: TabNavProps<Key>) {
  return (
    <div className={styles.nav} role="tablist">
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const active = tab.key === activeKey;
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active}
            className={`${styles.tab} ${active ? styles.active : ''}`}
            onClick={() => onSelect(tab.key)}
          >
            {Icon && <Icon size={14} />}
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
