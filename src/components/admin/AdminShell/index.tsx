'use client';
// 后台工作台壳子：侧边栏导航 + 视图切换
// 已实现：首页信息管理（含关于编辑器，P1）、评论管理（P3）、文章管理/写文章/标签管理（P4）；问答看板（A5）
// 每个菜单是独立链接 `/admin?menu=<key>`，激活状态由 URL 参数驱动，刷新不丢失。
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  LayoutDashboard,
  FileText,
  FolderGit2,
  Pencil,
  House,
  MessageCircle,
  Tag,
  MessageSquare,
  Users,
  Globe,
  Settings,
  ShieldCheck,
  Bot,
  Sparkles,
  ArrowRight,
  Play,
  type LucideIcon,
} from 'lucide-react';
import HomeInfoManager from '../managers/HomeInfoManager';
import CommentsManager from '../managers/CommentsManager';
import DashboardManager from '../managers/DashboardManager';
import AskAdminManager from '../managers/AskAdminManager';
import MyAskManager from '@/components/admin/MyAskManager';
import MyCommentsManager from '../managers/MyCommentsManager';
import ArticlesManager from '../managers/ArticlesManager';
import ProjectsManager from '../managers/ProjectsManager';
import ArticleEditor from '../managers/ArticleEditor';
import TagsManager from '../managers/TagsManager';
import UsersManager from '../managers/UsersManager';
import GuestsManager from '../managers/GuestsManager';
import SettingsManager from '../managers/SettingsManager';
import SecurityManager from '../managers/SecurityManager';
import type { SessionUser } from '@/types';
import styles from './index.module.css';
import Link from 'next/link';
import ThemeToggle from '@/components/layout/ThemeToggle';

interface NavItem {
  key: string;
  icon: LucideIcon;
  label: string;
  roles?: ('admin' | 'user')[];
}
interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: '// 管理',
    items: [
      { key: 'home', icon: House, label: '首页信息管理', roles: ['admin'] },
      { key: 'dash', icon: LayoutDashboard, label: '仪表盘', roles: ['admin'] },
      { key: 'ask', icon: Sparkles, label: '问答看板', roles: ['admin'] },
      { key: 'articles', icon: FileText, label: '文章管理', roles: ['admin'] },
      { key: 'projects', icon: FolderGit2, label: '项目管理', roles: ['admin'] },
      { key: 'editor', icon: Pencil, label: '写文章', roles: ['admin'] },
    ],
  },
  {
    label: '// 我的',
    items: [
      { key: 'mycomments', icon: MessageCircle, label: '我的评论', roles: ['admin', 'user'] },
      { key: 'myask', icon: Bot, label: '我的问答', roles: ['admin', 'user'] },
      { key: 'security', icon: ShieldCheck, label: '账户安全', roles: ['admin', 'user'] },
    ],
  },
  {
    label: '// 系统',
    items: [
      { key: 'tags', icon: Tag, label: '标签管理', roles: ['admin'] },
      { key: 'comments', icon: MessageSquare, label: '评论管理', roles: ['admin'] },
      { key: 'users', icon: Users, label: '用户管理', roles: ['admin'] },
      { key: 'guests', icon: Globe, label: '游客', roles: ['admin'] },
      { key: 'settings', icon: Settings, label: '设置', roles: ['admin'] },
    ],
  },
];

const VIEW_LABELS: Record<string, string> = {
  dash: '仪表盘',
  articles: '文章管理',
  projects: '项目管理',
  editor: '写文章',
  home: '首页信息管理',
  ask: '问答看板',
  mycomments: '我的评论',
  myask: '我的问答',
  security: '账户安全',
  tags: '标签管理',
  comments: '评论管理',
  users: '用户管理',
  guests: '游客',
  settings: '设置',
};

// 侧栏宽度：默认 200px，可拖到 160~420px，且始终给主区留 360px
const SIDE_DEFAULT_WIDTH = 200;
const SIDE_MIN_WIDTH = 160;
const SIDE_MAX_WIDTH = 420;
const SIDE_WIDTH_STEP = 24;
const SIDE_STORAGE_KEY = 'suhua.admin.sidebar';

/** 把目标宽度夹进可用区间（窗口变窄时上限跟着降） */
function clampSideWidth(width: number) {
  const upperBound = Math.min(SIDE_MAX_WIDTH, Math.max(SIDE_MIN_WIDTH, window.innerWidth - 360));
  return Math.min(upperBound, Math.max(SIDE_MIN_WIDTH, Math.round(width)));
}

// ≤800px 时侧栏固定成 56px 图标栏（见 CSS 媒体查询）：收起状态在那里不该再生效，否则导航点不动
const NARROW_SCREEN_QUERY = '(max-width: 800px)';

function subscribeNarrowScreen(onChange: () => void) {
  const mediaQuery = window.matchMedia(NARROW_SCREEN_QUERY);
  mediaQuery.addEventListener('change', onChange);
  return () => mediaQuery.removeEventListener('change', onChange);
}

function getNarrowScreenSnapshot() {
  return window.matchMedia(NARROW_SCREEN_QUERY).matches;
}

interface AdminShellProps {
  user: SessionUser;
}

export default function AdminShell({ user }: AdminShellProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  async function logout() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // 即使请求失败也清理本地状态并回首页
    }
    router.push('/');
    router.refresh();
  }

  // 根据当前用户角色过滤可见侧边栏导航分组
  const filteredGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.roles || item.roles.includes(user.role as 'admin' | 'user')),
  })).filter((group) => group.items.length > 0);

  const allowedKeys = filteredGroups.flatMap((group) => group.items.map((item) => item.key));

  // 默认激活菜单：admin 默认仪表盘，普通 user 默认「我的评论」
  const defaultMenu = user.role === 'admin' ? 'dash' : 'mycomments';

  // 当前激活菜单由 URL 参数 `?menu=` 指定；缺省或无权限时回退到对应角色的默认菜单
  const rawMenu = searchParams.get('menu') ?? '';
  const view = allowedKeys.includes(rawMenu) ? rawMenu : defaultMenu;
  // 编辑器实例身份**不跟 URL 走**（2026-09-19 修「新建文章首次自动保存后编辑器整块重建」）：
  // URL 的 `?id=` 只是外部导航的事实来源（整页加载走下面的 useState 初值，会话内的变化走渲染期判断），
  // 编辑器自己新建/发布后补进 URL 的那个 id 是**记录**不是**导航** —— 认了它就会把编辑器卸载重建。
  const urlArticleId = view === 'editor' ? (searchParams.get('id') ?? null) : null;
  const [editorArticleId, setEditorArticleId] = useState<string | null>(urlArticleId);
  // 实例 key 编号：`editorArticleId` 刻意不跟自认领的 id 变，于是「`?id=X` 掉回无 id」这种同值换会话只能靠它区分
  const [editorKeyNum, setEditorKeyNum] = useState(0);
  // 编辑器自己认领、并补进 URL 的 id（`onArticleIdAdopted` 上报）；参与渲染期判断 ⇒ 只能是 state
  const [adoptedArticleId, setAdoptedArticleId] = useState<string | null>(null);
  // 上一次判断时的 URL id（基线快照）：与 `urlArticleId` 对比，才知道 id 动过没有
  const [lastUrlArticleId, setLastUrlArticleId] = useState<string | null>(urlArticleId);
  // 顶栏里给编辑器留的空槽：由 ArticleEditor 用 portal 填入「返回/字数/状态/预览/设置/发布」，省掉编辑器自己那一行
  const [editorTopBarSlot, setEditorTopBarSlot] = useState<HTMLElement | null>(null);
  // 侧栏宽度与整栏折叠：宽度在拖动/键盘里改，折叠由边界箭头切换，两者都记进 localStorage
  const [sideWidth, setSideWidth] = useState(SIDE_DEFAULT_WIDTH);
  const [sideCollapsed, setSideCollapsed] = useState(false);
  // 侧栏此刻是否真的收起来了：窄屏强制展示图标栏，忽略持久化的收起状态
  const isNarrowScreen = useSyncExternalStore(subscribeNarrowScreen, getNarrowScreenSnapshot, () => false);
  const sideHidden = sideCollapsed && !isNarrowScreen;
  const shellRef = useRef<HTMLDivElement>(null);
  const sideDragRef = useRef<{ startX: number; startWidth: number; width: number } | null>(null);

  // 挂载后才读存储：服务端拿不到 localStorage，首屏先按默认宽度渲染再校正
  useEffect(() => {
    const saved = localStorage.getItem(SIDE_STORAGE_KEY);
    if (!saved) return;
    try {
      const parsed = JSON.parse(saved) as { width?: unknown; collapsed?: unknown };
      // 这是一次性的「与外部存储同步」，不是渲染期可派生的状态；多一次挂载后渲染可接受
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (typeof parsed.width === 'number') setSideWidth(clampSideWidth(parsed.width));
      setSideCollapsed(parsed.collapsed === true);
    } catch {
      // 存储内容不是合法 JSON 时按默认宽度展示
    }
  }, []);

  /** 把宽度写进 CSS 变量；拖动中直接改 DOM，避免每帧重渲染整个工作台 */
  function applySideWidth(width: number) {
    shellRef.current?.style.setProperty('--sideWidth', `${width}px`);
  }

  function persistSidebar(width: number, collapsed: boolean) {
    try {
      localStorage.setItem(SIDE_STORAGE_KEY, JSON.stringify({ width, collapsed }));
    } catch {
      // 存储不可用（隐私模式 / 配额满）时只保留本次会话的宽度
    }
  }

  function toggleSidebar() {
    const nextCollapsed = !sideCollapsed;
    setSideCollapsed(nextCollapsed);
    persistSidebar(sideWidth, nextCollapsed);
  }

  // 按下抓握带：记下起点与当时宽度，指针捕获后移出边界也能继续拖
  function handleSidePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    sideDragRef.current = { startX: event.clientX, startWidth: sideWidth, width: sideWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  function handleSidePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = sideDragRef.current;
    if (!drag) return;
    drag.width = clampSideWidth(drag.startWidth + event.clientX - drag.startX);
    applySideWidth(drag.width);
  }

  function handleSidePointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    const drag = sideDragRef.current;
    if (!drag) return;
    sideDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    setSideWidth(drag.width);
    persistSidebar(drag.width, sideCollapsed);
  }

  // 键盘：左右方向键按 24px 步进，与拖动共用同一套边界
  function handleSideKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -SIDE_WIDTH_STEP : SIDE_WIDTH_STEP;
    const nextWidth = clampSideWidth(sideWidth + step);
    setSideWidth(nextWidth);
    persistSidebar(nextWidth, sideCollapsed);
  }

  // 渲染期调整 state（官方「按 props 调整 state」写法）。不用 effect：lint 判 cascading render，
  // 且 effect 晚一帧会让 ArticleEditor 先拿过期 articleId 挂载一次、发出一个错 id 的 GET
  if (view !== 'editor') {
    // 离开编辑器需重置，否则回到同一篇会被误判成编辑器自己补的 URL
    if (adoptedArticleId !== null) setAdoptedArticleId(null);
    if (lastUrlArticleId !== null) setLastUrlArticleId(null);
  } else if (urlArticleId !== lastUrlArticleId) {
    setLastUrlArticleId(urlArticleId); // 更新lastUrlArticleId
    // 只忽略编辑器自己补的那个 id；与会话值相同则说明是 `enterEditor` 发起的，跳过可免挂载两次
    const isSelfAdopted = urlArticleId !== null && urlArticleId === adoptedArticleId;
    // 前进/后退把 URL 切到另一篇（或切回无 id）场景
    if (!isSelfAdopted && urlArticleId !== editorArticleId) {
      setAdoptedArticleId(null);
      setEditorArticleId(urlArticleId);
      setEditorKeyNum((prev) => prev + 1);
    }
  }

  useEffect(() => {
    if (rawMenu && !allowedKeys.includes(rawMenu)) {
      router.replace(`/admin?menu=${defaultMenu}`);
    }
  }, [rawMenu, allowedKeys, defaultMenu, router]);

  function goView(key: string) {
    router.push(`/admin?menu=${key}`);
  }
  /** 显式进入编辑器：新建传 `null`，编辑某篇传它的 id。所有入口走这里，实例身份在渲染前就定好 */
  function enterEditor(articleId: string | null) {
    setAdoptedArticleId(null); // 重置草稿保存后的id
    setEditorArticleId(articleId);
    setEditorKeyNum((prev) => prev + 1);
    router.push(articleId === null ? '/admin?menu=editor' : `/admin?menu=editor&id=${articleId}`);
  }
  function newArticle() {
    enterEditor(null);
  }
  function editArticle(id: string) {
    enterEditor(id);
  }
  return (
    <div
      ref={shellRef}
      className={styles.shell}
      style={{ '--sideWidth': `${sideHidden ? 0 : sideWidth}px` } as React.CSSProperties}
    >
      {/* 侧边栏（收起时宽度归零，内容交给 inert 断掉焦点与点击） */}
      <aside
        className={`${styles.side} ${sideHidden ? styles.sideCollapsed : ''}`}
        inert={sideHidden}
        aria-hidden={sideHidden ? true : undefined}
      >
        <div className={styles.brand}>
          <div className={styles.logo}>N</div>
          <div>
            <div className={styles.brandName}>suhua.site</div>
            <div className={styles.brandSub}>admin v1.0</div>
          </div>
        </div>

        {filteredGroups.map((group) => (
          <div key={group.label}>
            <div className={styles.group}>{group.label}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = view === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`${styles.nav} ${active ? styles.active : ''}`}
                  // 「写文章」= 开一篇新的，必须走 `newArticle()`（`goView` 只改 URL、不重置会话，编辑器会赖在上一篇）
                  onClick={() => (item.key === 'editor' ? newArticle() : goView(item.key))}
                >
                  <span className={styles.icon}>
                    <Icon size={16} strokeWidth={active ? 2.2 : 1.75} />
                  </span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        ))}

        <div className={styles.sideFooter}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ color: 'var(--text)', fontWeight: 600 }}>{user.name ?? '未命名用户'}</span>
            <span style={{ color: 'var(--muted)', fontSize: 11 }}>{user.role}</span>
          </div>
          <a
            href="#"
            title="退出登录"
            onClick={(event) => {
              event.preventDefault();
              logout();
            }}
          >
            <span>退出登录</span>
            <ArrowRight size={12} />
          </a>
        </div>
      </aside>

      {/* 右边界：整条是拖动调宽的抓握带，150px 处的箭头负责整栏收放 */}
      <div className={`${styles.sideEdge} ${sideHidden ? styles.sideEdgeCollapsed : ''}`}>
        <div
          className={styles.sideGrip}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整菜单栏宽度"
          aria-valuenow={sideWidth}
          aria-valuemin={SIDE_MIN_WIDTH}
          aria-valuemax={SIDE_MAX_WIDTH}
          tabIndex={0}
          onPointerDown={handleSidePointerDown}
          onPointerMove={handleSidePointerMove}
          onPointerUp={handleSidePointerEnd}
          onPointerCancel={handleSidePointerEnd}
          onKeyDown={handleSideKeyDown}
        />
        <button
          type="button"
          className={styles.collapseToggle}
          onClick={toggleSidebar}
          aria-label={sideHidden ? '展开菜单栏' : '收起菜单栏'}
          aria-expanded={!sideHidden}
          title={sideHidden ? '展开菜单栏' : '收起菜单栏'}
        >
          <Play
            size={7}
            fill="currentColor"
            strokeWidth={0}
            className={`${styles.collapseArrow} ${sideHidden ? '' : styles.arrowFlip}`}
          />
        </button>
      </div>

      {/* 主工作区 */}
      <main className={styles.main}>
        <div className={styles.mainTop}>
          <span className={styles.breadcrumb}>
            {user.role === 'admin' ? 'admin' : 'user'} <b>~/{VIEW_LABELS[view] ?? view}</b>
          </span>
          {/* 编辑器专用空槽：写文章时它撑满中段，操作条由 ArticleEditor 用 portal 填进来 */}
          {view === 'editor' && <div ref={setEditorTopBarSlot} className={styles.editorSlot} />}
          <div className={styles.rightArea}>
            <ThemeToggle />
            <Link className={styles.viewSite} href="/">
              预览站点
            </Link>
          </div>
        </div>

        <div
          className={
            view === 'myask'
              ? styles.fullContentWrap
              : view === 'editor'
                ? styles.editorContentWrap
                : styles.contentWrap
          }
        >
          {view === 'home' ? (
            <HomeInfoManager />
          ) : view === 'dash' ? (
            <DashboardManager onNew={newArticle} onEdit={editArticle} onManage={() => goView('articles')} />
          ) : view === 'articles' ? (
            <ArticlesManager onNew={newArticle} onEdit={editArticle} />
          ) : view === 'projects' ? (
            <ProjectsManager />
          ) : view === 'editor' ? (
            <ArticleEditor
              key={`editor:${editorKeyNum}`}
              articleId={editorArticleId}
              topBarSlot={editorTopBarSlot}
              onArticleIdAdopted={(id) => {
                setAdoptedArticleId(id);
              }}
            />
          ) : view === 'ask' ? (
            <AskAdminManager />
          ) : view === 'mycomments' ? (
            <MyCommentsManager />
          ) : view === 'myask' ? (
            <MyAskManager />
          ) : view === 'security' ? (
            <SecurityManager user={user} />
          ) : view === 'tags' ? (
            <TagsManager />
          ) : view === 'comments' ? (
            <CommentsManager />
          ) : view === 'users' ? (
            <UsersManager />
          ) : view === 'guests' ? (
            <GuestsManager />
          ) : view === 'settings' ? (
            <SettingsManager />
          ) : (
            <Placeholder label="设置" desc="站点信息、主题、评论设置（P3 实现）" />
          )}
        </div>
      </main>
    </div>
  );
}

function Placeholder({ label, desc }: { label: string; desc: string }) {
  return (
    <div className={styles.placeholder}>
      <div className={styles.placeholderIcon}>
        <Settings size={28} strokeWidth={1.5} />
      </div>
      <h2>{label}</h2>
      <p>{desc}</p>
    </div>
  );
}
