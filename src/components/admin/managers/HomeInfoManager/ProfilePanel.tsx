'use client';
// 个人信息 Tab：开始日期（首页 years_coding 由它算）+ 联系方式
// 统计数字一律来自数据库（已发布文章数 / 项目数），后台没有手填入口
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, RotateCcw, Save, X } from 'lucide-react';
import Select from '@/components/ui/Select';
import Spinner from '@/components/ui/Spinner';
import { toast } from '@/components/ui/Toast';
import { CONTACT_ICONS, CONTACT_ICON_OPTIONS } from '@/lib/site/contactIcons';
import { buildHomeStats, type HomeCounts } from '@/lib/site/homeStats';
import {
  DEFAULT_HOME_INFO,
  MAX_HOME_CONTACTS,
  MAX_HOME_PHRASES,
  type ContactIconKey,
  type HomeContact,
  type HomeInfo,
} from '@/types/home';
import styles from './ProfilePanel.module.css';

/** 计数占位：GET 回来之前首页预览按 0 渲染（此时只有年限一项） */
const EMPTY_COUNTS: HomeCounts = { publishedArticles: 0, projects: 0 };

/** 新建联系方式的稳定 id：非安全上下文（局域网 http）没有 randomUUID，退回时间戳 */
function createContactId() {
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `contact-${suffix}`;
}

export default function ProfilePanel() {
  const [info, setInfo] = useState<HomeInfo>(DEFAULT_HOME_INFO);
  const [initialInfo, setInitialInfo] = useState<HomeInfo>(DEFAULT_HOME_INFO);
  const [counts, setCounts] = useState<HomeCounts>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch('/api/admin/home-info');
        if (response.ok) {
          const data = (await response.json()) as { info: HomeInfo; counts: HomeCounts };
          if (!cancelled) {
            setInfo(data.info);
            setInitialInfo(data.info);
            setCounts(data.counts);
          }
        }
      } catch {
        // 读取失败时保留默认值：保存会整体覆盖，不影响继续编辑
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const isDirty = JSON.stringify(info) !== JSON.stringify(initialInfo);
  const stats = buildHomeStats(counts, info.codingSince, new Date());

  function updateContact(index: number, patch: Partial<HomeContact>) {
    setInfo((prev) => ({
      ...prev,
      contacts: prev.contacts.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
    }));
  }

  function moveContact(index: number, direction: -1 | 1) {
    setInfo((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.contacts.length) return prev;
      const contacts = [...prev.contacts];
      [contacts[index], contacts[target]] = [contacts[target], contacts[index]];
      return { ...prev, contacts };
    });
  }

  function removeContact(index: number) {
    setInfo((prev) => ({ ...prev, contacts: prev.contacts.filter((_, itemIndex) => itemIndex !== index) }));
  }

  function addContact() {
    setInfo((prev) => {
      if (prev.contacts.length >= MAX_HOME_CONTACTS) return prev;
      const blank: HomeContact = { id: createContactId(), icon: 'link', name: '', value: '', href: '' };
      return { ...prev, contacts: [...prev.contacts, blank] };
    });
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    try {
      const response = await fetch('/api/admin/home-info', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(info),
      });
      const result = (await response.json()) as { info?: HomeInfo; msg?: string };
      if (response.ok && result.info) {
        setInfo(result.info);
        setInitialInfo(result.info);
        toast.success('首页信息已保存');
      } else {
        toast.error(result.msg ?? '保存失败');
      }
    } catch {
      toast.error('保存失败，请检查网络');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className={styles.loading}>个人信息加载中…</div>;
  }

  return (
    <div className={styles.container}>
      <div className={styles.sectionTitle}>{'// 首页统计条'}</div>
      <div className={styles.panel}>
        <div className={styles.row}>
          <div className={styles.info}>
            <div className={styles.key}>开始写代码的日期</div>
            <div className={styles.desc}>首页 years_coding 由此按整年计算，不手填年数；留空或非法会回落默认值</div>
          </div>
          <div className={styles.control}>
            <input
              type="date"
              className={styles.dateInput}
              aria-label="开始写代码的日期"
              value={info.codingSince}
              onChange={(event) => setInfo({ ...info, codingSince: event.target.value })}
            />
          </div>
        </div>

        <div className={styles.row}>
          <div className={styles.info}>
            <div className={styles.key}>当前首页显示</div>
            <div className={styles.desc}>文章数 = 已发布文章，项目数 = 项目表全部；为 0 的项不展示</div>
          </div>
          <div className={styles.control}>
            <div className={styles.statStrip}>
              {stats.map((stat) => (
                <span className={styles.statItem} key={stat.label}>
                  <b>
                    {stat.num}
                    {stat.suffix}
                  </b>{' '}
                  {stat.label}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className={styles.sectionTitle}>{'// 首页打字机文案'}</div>
      <div className={styles.panel}>
        <div className={styles.fieldBlock}>
          <div className={styles.key}>轮播文案</div>
          <div className={styles.desc}>
            一行一条，最多 {MAX_HOME_PHRASES} 行；超长会被截断，空行丢弃；全部清空则首页不显示这一行
          </div>
          <textarea
            className={styles.textarea}
            aria-label="首页轮播文案"
            value={info.phrases.join('\n')}
            rows={5}
            spellCheck={false}
            onChange={(event) => setInfo({ ...info, phrases: event.target.value.split('\n') })}
          />
        </div>
      </div>

      <div className={styles.sectionTitle}>{'// 联系方式'}</div>
      <div className={styles.panel}>
        {info.contacts.length === 0 ? (
          <div className={styles.empty}>还没有联系方式，点下面的按钮添加</div>
        ) : (
          info.contacts.map((contact, index) => {
            const Icon = CONTACT_ICONS[contact.icon];
            return (
              <div className={styles.contactRow} key={contact.id}>
                <span className={styles.contactIcon}>
                  <Icon size={16} strokeWidth={1.8} />
                </span>
                <Select
                  className={styles.iconSelect}
                  ariaLabel="图标"
                  value={contact.icon}
                  options={CONTACT_ICON_OPTIONS}
                  onChange={(next) => updateContact(index, { icon: next as ContactIconKey })}
                />
                <input
                  className={styles.textInput}
                  value={contact.name}
                  placeholder="名称，如 github"
                  aria-label="名称"
                  maxLength={24}
                  onChange={(event) => updateContact(index, { name: event.target.value })}
                />
                <input
                  className={styles.textInput}
                  value={contact.value}
                  placeholder="展示值，如 @suhua-dev"
                  aria-label="展示值"
                  maxLength={64}
                  onChange={(event) => updateContact(index, { value: event.target.value })}
                />
                <input
                  className={styles.linkInput}
                  value={contact.href}
                  placeholder="链接，留空 = 不可点"
                  aria-label="链接"
                  maxLength={300}
                  spellCheck={false}
                  onChange={(event) => updateContact(index, { href: event.target.value })}
                />
                <span className={styles.rowOps}>
                  <button type="button" onClick={() => moveContact(index, -1)} disabled={index === 0} title="上移">
                    <ArrowUp size={14} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveContact(index, 1)}
                    disabled={index === info.contacts.length - 1}
                    title="下移"
                  >
                    <ArrowDown size={14} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className={styles.danger}
                    onClick={() => removeContact(index)}
                    title="删除"
                  >
                    <X size={14} strokeWidth={2} />
                  </button>
                </span>
              </div>
            );
          })
        )}

        <button
          type="button"
          className={styles.addButton}
          onClick={addContact}
          disabled={info.contacts.length >= MAX_HOME_CONTACTS}
        >
          <Plus size={14} strokeWidth={2} /> 添加联系方式
        </button>
      </div>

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
              <Save size={14} /> 保存
            </>
          )}
        </button>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnGhost}`}
          onClick={() => setInfo(initialInfo)}
          disabled={!isDirty || saving}
        >
          <RotateCcw size={14} /> 放弃修改
        </button>
        {isDirty && <span className={styles.dirtyHint}>* 存在未保存的更改</span>}
      </div>
    </div>
  );
}
