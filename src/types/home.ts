/** 首页可配置信息：存 `Setting('home_info')`（JSON 字符串），由后台「首页信息管理 → 个人信息」维护 */

/** 联系方式图标白名单：库里只存 key，渲染时映射回 lucide 组件 */
export type ContactIconKey = 'email' | 'github' | 'x' | 'feed' | 'link';

export interface HomeContact {
  /** 稳定标识：列表 key、排序与增删都认它 */
  id: string;
  icon: ContactIconKey;
  /** 卡片标题，如 github */
  name: string;
  /** 卡片正文，如 @suhua-dev */
  value: string;
  /** 跳转地址；空串表示只展示不可点 */
  href: string;
}

export interface HomeInfo {
  /** 开始写代码的日期（YYYY-MM-DD）：首页 years_coding 由它算，不手填年数 */
  codingSince: string;
  /** 首页 Hero 打字机轮播文案：一条一项，空数组表示首页不显示这一行 */
  phrases: string[];
  contacts: HomeContact[];
}

/** 打字机文案条数上限：超出的保存时截断 */
export const MAX_HOME_PHRASES = 8;

/** 单条打字机文案字符上限 */
export const MAX_HOME_PHRASE_LENGTH = 120;

/** 联系方式条数上限：超出的保存时截断 */
export const MAX_HOME_CONTACTS = 12;

/** 默认值：首次进入后台 / 从未保存过时用它，保证首页不空 */
export const DEFAULT_HOME_INFO: HomeInfo = {
  codingSince: '2019-07-01',
  phrases: [
    '> 全栈开发者 · 开源爱好者 · 终身学习者',
    '> building things for the web since 2019',
    '> 喜欢把复杂的东西变得简单',
    '> stack: [TS, React, React Native, Node.js, SQLite]',
  ],
  contacts: [
    { id: 'contact-email', icon: 'email', name: 'email', value: 'hello@suhua.site', href: 'mailto:hello@suhua.site' },
    { id: 'contact-github', icon: 'github', name: 'github', value: '@suhua-dev', href: '' },
    { id: 'contact-x', icon: 'x', name: 'x / twitter', value: '@suhua_dev', href: '' },
    { id: 'contact-feed', icon: 'feed', name: 'feed', value: '/feed.xml', href: '' },
  ],
};

const CONTACT_ICON_KEYS: readonly ContactIconKey[] = ['email', 'github', 'x', 'feed', 'link'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CONTACT_ID_PATTERN = /^[\w-]{1,64}$/;

/** 校验并清洗首页配置：坏字段逐项回落默认值，不整份丢弃 */
export function sanitizeHomeInfo(input: unknown): HomeInfo {
  if (typeof input !== 'object' || input === null) return cloneDefaultHomeInfo();

  const raw = input as Record<string, unknown>;
  return {
    codingSince: sanitizeCodingSince(raw.codingSince),
    phrases: sanitizePhrases(raw.phrases),
    contacts: sanitizeContacts(raw.contacts),
  };
}

/** 深拷贝默认值：调用方会就地改副本，不能把模块级常量交出去 */
function cloneDefaultHomeInfo(): HomeInfo {
  return {
    codingSince: DEFAULT_HOME_INFO.codingSince,
    phrases: [...DEFAULT_HOME_INFO.phrases],
    contacts: DEFAULT_HOME_INFO.contacts.map((c) => ({ ...c })),
  };
}

/** 老记录没有 phrases 字段 → 用默认文案；显式换成空数组 → 保持空（首页不显示） */
function sanitizePhrases(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_HOME_INFO.phrases];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, MAX_HOME_PHRASE_LENGTH))
    .filter((item) => item.length > 0)
    .slice(0, MAX_HOME_PHRASES);
}

/** 合法日期串原样保留；格式错、日历上不存在（如 2-30）、或未来日期回落默认 */
function sanitizeCodingSince(value: unknown): string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return DEFAULT_HOME_INFO.codingSince;

  // `new Date('2020-02-30')` 会滚到 3-1，必须按年月日回读比对才知道日历上有没有这一天
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  const isSameDay =
    parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
  if (!isSameDay || parsed.getTime() > Date.now()) return DEFAULT_HOME_INFO.codingSince;
  return value;
}

/** 逐条清洗联系方式：丢掉非法项、限制条数、补齐 id 并去重 */
function sanitizeContacts(value: unknown): HomeContact[] {
  if (!Array.isArray(value)) return cloneDefaultHomeInfo().contacts;

  const seenIds = new Set<string>();
  const contacts: HomeContact[] = [];
  value.slice(0, MAX_HOME_CONTACTS).forEach((item, index) => {
    if (typeof item !== 'object' || item === null) return;
    const raw = item as Record<string, unknown>;
    const icon = CONTACT_ICON_KEYS.includes(raw.icon as ContactIconKey) ? (raw.icon as ContactIconKey) : 'link';
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 24) : '';
    const value = typeof raw.value === 'string' ? raw.value.trim().slice(0, 64) : '';
    const href = sanitizeContactHref(raw.href);

    // 名称与展示值都空 = 空卡片，直接丢掉
    if (!name && !value) return;

    const id = typeof raw.id === 'string' && CONTACT_ID_PATTERN.test(raw.id) && !seenIds.has(raw.id)
      ? raw.id
      : `contact-${index}-${contacts.length}`;
    seenIds.add(id);
    contacts.push({ id, icon, name, value, href });
  });

  return contacts;
}

/** 允许 mailto: / tel: / http(s) / 站内绝对路径；其余（含 `//` 协议相对）一律清空 */
function sanitizeContactHref(value: unknown): string {
  if (typeof value !== 'string') return '';
  const href = value.trim().slice(0, 300);
  if (!href) return '';
  if (/^(https?:\/\/|mailto:|tel:)/i.test(href)) return href;
  return href.startsWith('/') && !href.startsWith('//') ? href : '';
}
