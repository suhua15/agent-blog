'use client';
// 后台游客管理（只读）：游客为未登录按 IP 分配的身份，不能登录、不进用户列表
import { useCallback, useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import Pagination from '@/components/ui/Pagination';
import styles from './index.module.css';

interface GuestItem {
  id: string;
  name: string;
  ip: string;
  region: string | null;
  createdAt: string;
  lastSeenAt: string;
  usedTokens: number;
  limitTokens: number;
  sessionCount: number;
}

interface GuestsResponse {
  guests: GuestItem[];
  page: number;
  total: number;
  todayUsedTokens: number;
  dailyTokens: number;
}

const PAGE_SIZE = 20;

export default function GuestsManager() {
  const [guests, setGuests] = useState<GuestItem[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [todayUsedTokens, setTodayUsedTokens] = useState(0);
  const [dailyTokens, setDailyTokens] = useState(0);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (targetPage: number, query: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(targetPage), limit: String(PAGE_SIZE) });
      if (query) params.set('search', query);
      const response = await fetch(`/api/admin/guests?${params.toString()}`);
      if (!response.ok) return;
      const data = (await response.json()) as GuestsResponse;
      setGuests(data.guests);
      setPage(data.page);
      setTotal(data.total);
      setTodayUsedTokens(data.todayUsedTokens);
      setDailyTokens(data.dailyTokens);
    } catch {
      /* 保持现有列表 */
    } finally {
      setLoading(false);
    }
  }, []);

  // 在 effect 内定义 async 函数再调用：`set-state-in-effect` 规则判不出异步后续，直接调会被误判
  useEffect(() => {
    async function initialLoad() {
      await load(1, '');
    }
    void initialLoad();
  }, [load]);

  const submitSearch = useCallback(() => {
    const query = searchInput.trim();
    setSearch(query);
    void load(1, query);
  }, [load, searchInput]);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h2 className={styles.title}>游客</h2>
          <p className={styles.subtitle}>未登录访客按来源 IP 分配的身份，只能使用划词问答；共 {total} 个</p>
        </div>
        <div className={styles.usage}>
          今日全站游客已用 <b>{todayUsedTokens.toLocaleString()}</b> / {dailyTokens.toLocaleString()} token
        </div>
      </div>

      <div className={styles.searchRow}>
        <Search size={15} className={styles.searchIcon} />
        <input
          className={styles.searchInput}
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submitSearch();
          }}
          placeholder="按游客名或 IP 搜索"
        />
        <button type="button" className={styles.searchButton} onClick={submitSearch} disabled={loading}>
          搜索
        </button>
      </div>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>游客名</th>
              <th>IP</th>
              <th>归属地</th>
              <th>首次访问</th>
              <th>最近访问</th>
              <th>本月已用</th>
              <th>会话数</th>
            </tr>
          </thead>
          <tbody>
            {guests.map((guest) => (
              <tr key={guest.id}>
                <td className={styles.nameCell}>{guest.name}</td>
                <td className={styles.mono}>{guest.ip}</td>
                <td>{guest.region ?? '—'}</td>
                <td className={styles.mono}>{guest.createdAt}</td>
                <td className={styles.mono}>{guest.lastSeenAt}</td>
                <td className={styles.mono}>
                  {guest.usedTokens.toLocaleString()} / {guest.limitTokens.toLocaleString()}
                </td>
                <td className={styles.mono}>{guest.sessionCount}</td>
              </tr>
            ))}
            {guests.length === 0 && (
              <tr>
                <td colSpan={7} className={styles.emptyCell}>
                  {loading ? '加载中…' : search ? '没有匹配的游客' : '还没有游客使用过划词问答'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination page={page} pageSize={PAGE_SIZE} total={total} isLoading={loading} onChange={(next) => void load(next, search)} />
    </div>
  );
}
