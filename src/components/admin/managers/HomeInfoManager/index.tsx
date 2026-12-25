'use client';
// 首页信息管理：页内两个 tab（关于编辑器 / 个人信息），tab 记在 URL `?tab=`；已打开过的面板保活
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Info, User } from 'lucide-react';
import AboutEditor from '@/components/editor/AboutEditor';
import TabNav, { type TabNavItem } from '@/components/admin/ui/TabNav';
import ProfilePanel from './ProfilePanel';
import styles from './index.module.css';

type TabKey = 'about' | 'profile';

const TABS: TabNavItem<TabKey>[] = [
  { key: 'about', label: '关于编辑器', icon: Info },
  { key: 'profile', label: '个人信息', icon: User },
];

export default function HomeInfoManager() {
  const searchParams = useSearchParams();
  const activeTab: TabKey = searchParams.get('tab') === 'profile' ? 'profile' : 'about';

  // 打开过的 tab 保持挂载：切走再切回时未保存的草稿还在（卸载会静默丢掉）
  const [visitedTabs, setVisitedTabs] = useState<TabKey[]>([activeTab]);
  if (!visitedTabs.includes(activeTab)) setVisitedTabs([...visitedTabs, activeTab]);

  function selectTab(next: TabKey) {
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', next);
    // 原生 replaceState：只改 URL、不重新请求 RSC，切 tab 不必重渲整个服务端页面
    window.history.replaceState(null, '', `?${params.toString()}`);
  }

  return (
    <div className={styles.container}>
      <TabNav tabs={TABS} activeKey={activeTab} onSelect={selectTab} />
      {visitedTabs.includes('about') && (
        <div className={activeTab === 'about' ? styles.panel : styles.panelHidden}>
          <AboutEditor />
        </div>
      )}
      {visitedTabs.includes('profile') && (
        <div className={activeTab === 'profile' ? styles.panel : styles.panelHidden}>
          <ProfilePanel />
        </div>
      )}
    </div>
  );
}
