'use client';
// 后台设置管理组件：5 大分区（站点信息、主题与配色、评论设置、通知、数据与备份）+ 导出 + Toast
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, RotateCcw, Check, Save } from 'lucide-react';
import Spinner from '@/components/ui/Spinner';
import Select from '@/components/ui/Select';
import { DEFAULT_SITE_SETTINGS, type SiteSettings } from '@/types/settings';
import styles from './index.module.css';

export default function SettingsManager() {
  const [settings, setSettings] = useState<SiteSettings>(DEFAULT_SITE_SETTINGS);
  const [initialSettings, setInitialSettings] = useState<SiteSettings>(DEFAULT_SITE_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3500);
  }, []);

  // 1. 获取最新配置
  const refreshSettings = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/settings');
      if (response.ok) {
        const data = (await response.json()) as SiteSettings;
        setSettings(data);
        setInitialSettings(data);
      } else {
        showToast('获取设置失败');
      }
    } catch {
      showToast('网络异常，无法获取设置');
    }
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch('/api/admin/settings');
        if (response.ok && !cancelled) {
          const data = (await response.json()) as SiteSettings;
          setSettings(data);
          setInitialSettings(data);
        }
      } catch {
        /* ignore */
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // 判断是否有未保存的修改
  const isDirty = useMemo(() => {
    return JSON.stringify(settings) !== JSON.stringify(initialSettings);
  }, [settings, initialSettings]);

  // 2. 保存配置
  async function handleSave() {
    if (saving) return;
    try {
      setSaving(true);
      const response = await fetch('/api/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });

      if (response.ok) {
        const result = (await response.json()) as { ok: boolean; settings: SiteSettings };
        setSettings(result.settings);
        setInitialSettings(result.settings);
        showToast('✔ 设置已保存');
      } else {
        const err = (await response.json()) as { msg?: string };
        showToast(err.msg || '保存失败');
      }
    } catch {
      showToast('保存失败，请检查网络');
    } finally {
      setSaving(false);
    }
  }

  // 3. 放弃修改
  function handleReset() {
    refreshSettings();
    showToast('已重置为未保存状态');
  }

  // 4. 触发导出操作
  function handleExport(type: 'markdown' | 'json') {
    const endpoint = type === 'markdown' ? '/api/admin/settings/export/markdown' : '/api/admin/settings/export/json';

    showToast(`⇣ 正在打包导出 ${type === 'markdown' ? 'Markdown' : 'JSON'} 备份...`);
    const link = document.createElement('a');
    link.href = endpoint;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.panel} style={{ textAlign: 'center', padding: '40px' }}>
          <span className={styles.desc}>正在加载系统设置...</span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.containerLayout}>
      <div className={styles.container}>
        {/* ============ 分区 1：站点信息 ============ */}
        <div className={styles.sectionTitle}>{'// 站点信息'}</div>
        <div className={styles.panel}>
          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>站点名称</div>
              <div className={styles.desc}>显示在浏览器标签页与页脚</div>
            </div>
            <div className={styles.control}>
              <input
                type="text"
                className={styles.input}
                value={settings.siteName}
                onChange={(e) => setSettings({ ...settings, siteName: e.target.value })}
                maxLength={50}
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>站点描述</div>
              <div className={styles.desc}>用于 SEO 与社交分享卡片</div>
            </div>
            <div className={styles.control}>
              <input
                type="text"
                className={styles.input}
                value={settings.siteDescription}
                onChange={(e) => setSettings({ ...settings, siteDescription: e.target.value })}
                maxLength={200}
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>站点语言</div>
              <div className={styles.desc}>影响阅读时长估算与搜索索引</div>
            </div>
            <div className={styles.control}>
              <Select
                className={styles.select}
                ariaLabel="站点语言"
                value={settings.siteLanguage}
                options={[
                  { value: 'zh-CN', label: '中文 (zh-CN)' },
                  { value: 'en', label: 'English (en)' },
                ]}
                onChange={(next) => setSettings({ ...settings, siteLanguage: next as 'zh-CN' | 'en' })}
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>时区</div>
              <div className={styles.desc}>全站日期格式化与文章发布基准时区</div>
            </div>
            <div className={styles.control}>
              <Select
                className={styles.select}
                ariaLabel="时区"
                value={settings.timezone}
                options={[
                  { value: 'Asia/Shanghai (UTC+8)', label: 'Asia/Shanghai (UTC+8)' },
                  { value: 'UTC', label: 'UTC (UTC+0)' },
                  { value: 'America/New_York (UTC-5)', label: 'America/New_York (UTC-5)' },
                ]}
                onChange={(next) => setSettings({ ...settings, timezone: next })}
              />
            </div>
          </div>
        </div>

        {/* ============ 分区 2：主题与配色 ============ */}
        <div className={styles.sectionTitle}>{'// 主题与配色'}</div>
        <div className={styles.panel}>
          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>配色方案</div>
              <div className={styles.desc}>鎏金终端 · suhua-molten-gold（已锁定，见配色方案说明）</div>
            </div>
            <div className={styles.control}>
              <div className={styles.colorSwatches}>
                <span className={styles.swatch} style={{ background: '#0a0c10' }} title="--bg 深空黑" />
                <span className={styles.swatch} style={{ background: '#ffbf00' }} title="--accent 鎏金" />
                <span className={styles.swatch} style={{ background: '#cc9a00' }} title="--accent-dim" />
                <span className={styles.swatch} style={{ background: '#8b7cf6' }} title="--violet 紫罗兰" />
                <span className={styles.swatch} style={{ background: '#cdd6e0' }} title="--text 主文本" />
                <span className={styles.swatch} style={{ background: '#5b6676' }} title="--muted 次要文本" />
              </div>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>主题模式</div>
              <div className={styles.desc}>深色（方案内置，浅色暂不支持）</div>
            </div>
            <div className={styles.control}>
              <span className={`${styles.pill} ${styles.pillPrimary}`}>深色</span>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>发光元素上限</div>
              <div className={styles.desc}>按方案规范同一屏 ≤ 3 个</div>
            </div>
            <div className={styles.control}>
              <span className={styles.pill}>3 个（固定）</span>
            </div>
          </div>
        </div>

        {/* ============ 分区 3：评论设置 ============ */}
        <div className={styles.sectionTitle}>{'// 评论设置'}</div>
        <div className={styles.panel}>
          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>全站评论总开关</div>
              <div className={styles.desc}>关闭后全站隐藏讨论区与已有评论，且禁止提交新评论</div>
            </div>
            <div className={styles.control}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={settings.commentsGlobalEnabled}
                  onChange={(e) => setSettings({ ...settings, commentsGlobalEnabled: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>允许发表新评论</div>
              <div className={styles.desc}>开启后访客可在文章下留言；关闭则保留已有历史评论展示，但关闭新评论提交</div>
            </div>
            <div className={styles.control}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={settings.allowNewComments}
                  disabled={!settings.commentsGlobalEnabled}
                  onChange={(e) => setSettings({ ...settings, allowNewComments: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>新评论需审核</div>
              <div className={styles.desc}>通过前不对外展示</div>
            </div>
            <div className={styles.control}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={settings.commentsRequireApproval}
                  disabled={!settings.commentsGlobalEnabled}
                  onChange={(e) => setSettings({ ...settings, commentsRequireApproval: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>邮箱验证</div>
              <div className={styles.desc}>评论需验证邮箱，降低垃圾评论</div>
            </div>
            <div className={styles.control}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={settings.commentsRequireEmailVerification}
                  disabled={!settings.commentsGlobalEnabled}
                  onChange={(e) => setSettings({ ...settings, commentsRequireEmailVerification: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </div>
          </div>
        </div>

        {/* ============ 分区 4：通知 ============ */}
        <div className={styles.sectionTitle}>{'// 通知'}</div>
        <div className={styles.panel}>
          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>新评论邮件通知</div>
              <div className={styles.desc}>有新留言时向博主邮箱发送通知</div>
            </div>
            <div className={styles.control}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={settings.emailNotifyOnComment}
                  onChange={(e) => setSettings({ ...settings, emailNotifyOnComment: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>每周数据摘要</div>
              <div className={styles.desc}>访问量、评论与订阅周报</div>
            </div>
            <div className={styles.control}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={settings.weeklyDataDigest}
                  onChange={(e) => setSettings({ ...settings, weeklyDataDigest: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </div>
          </div>
        </div>

        {/* ============ 分区 5：数据与备份 ============ */}
        <div className={styles.sectionTitle}>{'// 数据与备份'}</div>
        <div className={styles.panel}>
          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>导出全部文章</div>
              <div className={styles.desc}>Markdown 打包下载（附带 Frontmatter 头部元数据）</div>
            </div>
            <div className={styles.control}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnGhost}`}
                onClick={() => handleExport('markdown')}
              >
                <Download size={14} /> 导出 .md
              </button>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>导出站点数据</div>
              <div className={styles.desc}>文章 + 评论 + 标签 + 项目 + 用户（JSON）</div>
            </div>
            <div className={styles.control}>
              <button type="button" className={`${styles.btn} ${styles.btnGhost}`} onClick={() => handleExport('json')}>
                <Download size={14} /> 导出 .json
              </button>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>自动备份到 GitHub</div>
              <div className={styles.desc}>每次发布文章时触发自动提交备份</div>
            </div>
            <div className={styles.control}>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={settings.autoBackupGithub}
                  onChange={(e) => setSettings({ ...settings, autoBackupGithub: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.info}>
              <div className={styles.key}>上次备份</div>
              <div className={styles.desc}>最近一次数据导出或自动备份记录时间</div>
            </div>
            <div className={styles.control}>
              <span className={styles.pill}>{settings.lastBackupTime || '未备份'}</span>
            </div>
          </div>
        </div>

        {/* ============ 底部操作栏 ============ */}
        <div className={styles.actionsBar}>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={handleSave}
            disabled={saving || !isDirty}
          >
            {saving ? (
              <>
                <Spinner size={14} /> 保存中
              </>
            ) : (
              <>
                <Save size={14} /> 保存设置
              </>
            )}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnGhost}`}
            onClick={handleReset}
            disabled={!isDirty || saving}
          >
            <RotateCcw size={14} /> 放弃修改
          </button>
          {isDirty && <span className={styles.dirtyHint}>* 存在未保存的更改</span>}
        </div>

        {/* ============ Toast 提示 ============ */}
        {toast && (
          <div className={styles.toast}>
            <Check size={14} color="#ffbf00" />
            <span>{toast}</span>
          </div>
        )}
      </div>
    </div>
  );
}
