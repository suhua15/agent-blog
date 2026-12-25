'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { Bot, Coins, Database, Layers, SlidersHorizontal, Sparkles } from 'lucide-react';
import AskPricingManager from './AskPricingManager';
import AskBudgetManager from './AskBudgetManager';
import EmbeddingSettingsCard from './EmbeddingSettingsCard';
import DashboardView from './DashboardView';
import ModelsView from './ModelsView';
import SessionsView from './SessionsView';
import SessionDrawer from './SessionDrawer';
import ModelFormModal from './ModelsView/ModelFormModal';
import DeleteModelModal from './ModelsView/DeleteModelModal';
import TabNav, { type TabNavItem } from '@/components/admin/ui/TabNav';
import type {
  AuditSessionItem,
  DashboardStats,
  ModelItem,
  SessionDetailData,
  TabKey,
  TrendItem,
} from './types';
import styles from './index.module.css';

const TABS: TabNavItem<TabKey>[] = [
  { key: 'dashboard', label: '大盘概览', icon: Sparkles },
  { key: 'models', label: '免费模型池管理', icon: Layers },
  { key: 'sessions', label: '全站问答审计', icon: Bot },
  { key: 'pricing', label: '主流大模型价格维护', icon: Coins },
  { key: 'budget', label: '免费额度配置', icon: SlidersHorizontal },
  { key: 'embedding', label: '检索配置', icon: Database },
];

export default function AskAdminManager() {
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');

  // 大盘状态
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [trend, setTrend] = useState<TrendItem[]>([]);
  const [loadingDashboard, setLoadingDashboard] = useState(true);

  // 模型池状态
  const [models, setModels] = useState<ModelItem[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  // 会话审计状态
  const [sessions, setSessions] = useState<AuditSessionItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  // 抽屉宽度与拖拽状态
  const [drawerWidth, setDrawerWidth] = useState<number>(1050);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragStartXRef = useRef<number>(0);
  const dragStartWidthRef = useRef<number>(1050);

  // 模型编辑/新建 Modal 状态
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<Partial<ModelItem> | null>(null);

  // 会话审计详情抽屉
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [auditSessionDetail, setAuditSessionDetail] = useState<SessionDetailData | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // 删除确认 Modal 状态
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);

  const fetchDashboardData = useCallback(async () => {
    setLoadingDashboard(true);
    try {
      const res = await fetch('/api/admin/ask/dashboard');
      if (res.ok) {
        const data = await res.json();
        setStats(data.stats);
        setTrend(data.trend || []);
        setModels(data.models || []);
      }
    } catch {
      // 降级
    } finally {
      setLoadingDashboard(false);
    }
  }, []);

  const fetchModelsData = useCallback(async () => {
    setLoadingModels(true);
    try {
      const res = await fetch('/api/admin/ask/models');
      if (res.ok) {
        const data = await res.json();
        setModels(data.models || []);
      }
    } catch {
      // 降级
    } finally {
      setLoadingModels(false);
    }
  }, []);

  const fetchSessionsData = useCallback(async (nextPage = 1, query = '') => {
    setLoadingSessions(true);
    try {
      const url = `/api/admin/ask/sessions?page=${nextPage}&limit=15${
        query ? `&search=${encodeURIComponent(query)}` : ''
      }`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        setSessions(data.sessions || []);
        setPage(data.page || 1);
        setTotalPages(data.totalPages || 1);
      }
    } catch {
      // 降级
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const handleSwitchTab = (tab: TabKey) => {
    setActiveTab(tab);
    if (tab === 'dashboard') fetchDashboardData();
    if (tab === 'models') fetchModelsData();
    if (tab === 'sessions') fetchSessionsData(1, searchQuery);
  };

  useEffect(() => {
    let isCancelled = false;

    async function loadInitial() {
      try {
        const res = await fetch('/api/admin/ask/dashboard');
        if (!isCancelled && res.ok) {
          const data = await res.json();
          setStats(data.stats);
          setTrend(data.trend || []);
          setModels(data.models || []);
        }
      } catch {
        // 降级
      } finally {
        if (!isCancelled) setLoadingDashboard(false);
      }
    }

    loadInitial();
    return () => {
      isCancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (event: globalThis.MouseEvent) => {
      const deltaX = dragStartXRef.current - event.clientX;
      const nextWidth = Math.max(
        520,
        Math.min(window.innerWidth * 0.92, dragStartWidthRef.current + deltaX),
      );
      setDrawerWidth(nextWidth);
    };
    const handleMouseUp = () => setIsDragging(false);

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging]);

  const handleStartDrag = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(true);
    dragStartXRef.current = event.clientX;
    dragStartWidthRef.current = drawerWidth;
  };

  const handleOpenAudit = async (sessionId: string) => {
    setSelectedSessionId(sessionId);
    setDrawerOpen(true);
    setLoadingDetail(true);
    try {
      const res = await fetch(`/api/admin/ask/sessions/${sessionId}`);
      if (res.ok) {
        const data = await res.json();
        setAuditSessionDetail(data.session);
      }
    } catch {
      // 降级
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleCloseDrawer = () => {
    setDrawerOpen(false);
    setSelectedSessionId(null);
  };

  const handleToggleEnabled = async (model: ModelItem) => {
    try {
      const res = await fetch(`/api/admin/ask/models/${model.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !model.enabled }),
      });
      if (res.ok) {
        setModels((previous) =>
          previous.map((item) =>
            item.id === model.id ? { ...item, enabled: !item.enabled } : item,
          ),
        );
      }
    } catch {
      // 错误处理
    }
  };

  const handleResetUsage = async (modelId: string) => {
    try {
      const res = await fetch(`/api/admin/ask/models/${modelId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetUsage: true }),
      });
      if (res.ok) {
        setModels((previous) =>
          previous.map((item) =>
            item.id === modelId ? { ...item, monthlyUsedTokens: 0, usagePercent: 0 } : item,
          ),
        );
      }
    } catch {
      // 错误处理
    }
  };

  const handleAddModel = () => {
    setEditingModel({
      displayName: '',
      apiModel: 'qwen-plus',
      apiKey: '',
      provider: 'dashscope',
      monthlyCapTokens: 10000000,
      sort: 10,
      enabled: true,
    });
    setModelModalOpen(true);
  };

  const handleEditModel = (model: ModelItem) => {
    setEditingModel(model);
    setModelModalOpen(true);
  };

  const handleUpdateEditingModel = (patch: Partial<ModelItem>) => {
    setEditingModel((current) => (current === null ? current : { ...current, ...patch }));
  };

  const handleDeleteModel = (modelId: string) => {
    setDeletingModelId(modelId);
    setDeleteModalOpen(true);
  };

  const handleSaveModel = async () => {
    if (!editingModel?.displayName || !editingModel?.apiModel) return;

    const hasApiKey = Boolean(editingModel.apiKey?.trim()) || editingModel.apiKeyConfigured;
    if (!hasApiKey) return;

    try {
      if (editingModel.id) {
        const res = await fetch(`/api/admin/ask/models/${editingModel.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(editingModel),
        });
        if (res.ok) {
          fetchModelsData();
          setModelModalOpen(false);
        }
      } else {
        const res = await fetch('/api/admin/ask/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(editingModel),
        });
        if (res.ok) {
          fetchModelsData();
          setModelModalOpen(false);
        }
      }
    } catch {
      // 错误处理
    }
  };

  const handleConfirmDeleteModel = async () => {
    if (!deletingModelId) return;
    try {
      const res = await fetch(`/api/admin/ask/models/${deletingModelId}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setModels((previous) => previous.filter((item) => item.id !== deletingModelId));
        setDeleteModalOpen(false);
        setDeletingModelId(null);
      }
    } catch {
      // 错误处理
    }
  };

  return (
    <div className={styles.container}>
      <TabNav tabs={TABS} activeKey={activeTab} onSelect={handleSwitchTab} />

      {activeTab === 'dashboard' && (
        <DashboardView
          stats={stats}
          trend={trend}
          models={models}
          loading={loadingDashboard}
          onManageModels={() => handleSwitchTab('models')}
        />
      )}

      {activeTab === 'models' && (
        <ModelsView
          models={models}
          loading={loadingModels}
          onAdd={handleAddModel}
          onToggleEnabled={handleToggleEnabled}
          onResetUsage={handleResetUsage}
          onEdit={handleEditModel}
          onDelete={handleDeleteModel}
        />
      )}

      {activeTab === 'sessions' && (
        <SessionsView
          sessions={sessions}
          loading={loadingSessions}
          searchQuery={searchQuery}
          page={page}
          totalPages={totalPages}
          selectedSessionId={selectedSessionId}
          onSearchChange={setSearchQuery}
          onSearch={() => fetchSessionsData(1, searchQuery)}
          onPageChange={(nextPage) => fetchSessionsData(nextPage, searchQuery)}
          onOpenAudit={handleOpenAudit}
        />
      )}

      {activeTab === 'pricing' && <AskPricingManager />}
      {activeTab === 'budget' && <AskBudgetManager />}
      {activeTab === 'embedding' && <EmbeddingSettingsCard />}

      {drawerOpen && (
        <SessionDrawer
          detail={auditSessionDetail}
          loading={loadingDetail}
          drawerWidth={drawerWidth}
          isDragging={isDragging}
          onClose={handleCloseDrawer}
          onStartDrag={handleStartDrag}
        />
      )}

      <ModelFormModal
        open={modelModalOpen}
        editingModel={editingModel}
        onClose={() => setModelModalOpen(false)}
        onChange={handleUpdateEditingModel}
        onConfirm={handleSaveModel}
      />

      <DeleteModelModal
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        onConfirm={handleConfirmDeleteModel}
      />
    </div>
  );
}
