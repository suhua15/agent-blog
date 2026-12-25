import { GitBranch, Link as LinkIcon, Mail, Rss, X, type LucideIcon } from 'lucide-react';
import type { ContactIconKey } from '@/types/home';

/** 联系方式图标：库里存 key，渲染时从这里映射回组件（新增 key 必须同步 `ContactIconKey`） */
export const CONTACT_ICONS: Record<ContactIconKey, LucideIcon> = {
  email: Mail,
  github: GitBranch,
  x: X,
  feed: Rss,
  link: LinkIcon,
};

/** 后台「图标」下拉的选项，顺序即上表顺序 */
export const CONTACT_ICON_OPTIONS: Array<{ value: ContactIconKey; label: string }> = [
  { value: 'email', label: '邮件' },
  { value: 'github', label: 'GitHub' },
  { value: 'x', label: 'X / Twitter' },
  { value: 'feed', label: 'RSS' },
  { value: 'link', label: '通用链接' },
];
