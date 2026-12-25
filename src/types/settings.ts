/** 站点全局配置类型定义与默认值 */

export interface SiteSettings {
  // 站点信息
  siteName: string;
  siteDescription: string;
  siteLanguage: 'zh-CN' | 'en';
  timezone: string;

  // 主题与配色 (显示 / 锁定项)
  themeScheme: string; // 'suhua-molten-gold'
  themeMode: 'dark'; // 固定深色
  glowLimit: number; // 3 个（固定）

  // 评论设置
  commentsGlobalEnabled: boolean; // 全站评论总开关：关闭时不展示现有评论且禁止发表
  allowNewComments: boolean; // 允许发表新评论：关闭后仍展示已有历史评论，但关闭新评论入口
  commentsRequireApproval: boolean; // 新评论需审核
  commentsRequireEmailVerification: boolean; // 邮箱验证

  // 通知
  emailNotifyOnComment: boolean;
  weeklyDataDigest: boolean;

  // 数据与备份
  autoBackupGithub: boolean;
  lastBackupTime: string | null;
}

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  siteName: 'suhua.site',
  siteDescription: '极简终端风个人博客 · 鎏金配色',
  siteLanguage: 'zh-CN',
  timezone: 'Asia/Shanghai (UTC+8)',
  themeScheme: 'suhua-molten-gold',
  themeMode: 'dark',
  glowLimit: 3,
  commentsGlobalEnabled: true,
  allowNewComments: true,
  commentsRequireApproval: true,
  commentsRequireEmailVerification: false,
  emailNotifyOnComment: true,
  weeklyDataDigest: true,
  autoBackupGithub: true,
  lastBackupTime: '2026-08-30 11:42',
};

/** 校验并清洗保存的配置，确保类型安全 */
export function sanitizeSiteSettings(input: unknown): SiteSettings {
  if (typeof input !== 'object' || input === null) {
    return { ...DEFAULT_SITE_SETTINGS };
  }

  const raw = input as Record<string, unknown>;

  // 兼容老配置中的 commentsEnabled 字段
  const legacyCommentsEnabled = typeof raw.commentsEnabled === 'boolean' ? raw.commentsEnabled : undefined;

  const commentsGlobalEnabled =
    typeof raw.commentsGlobalEnabled === 'boolean'
      ? raw.commentsGlobalEnabled
      : legacyCommentsEnabled !== undefined
        ? legacyCommentsEnabled
        : DEFAULT_SITE_SETTINGS.commentsGlobalEnabled;

  const allowNewComments =
    typeof raw.allowNewComments === 'boolean'
      ? raw.allowNewComments
      : legacyCommentsEnabled !== undefined
        ? legacyCommentsEnabled
        : DEFAULT_SITE_SETTINGS.allowNewComments;

  return {
    siteName: typeof raw.siteName === 'string' && raw.siteName.trim() ? raw.siteName.trim().slice(0, 50) : DEFAULT_SITE_SETTINGS.siteName,
    siteDescription: typeof raw.siteDescription === 'string' ? raw.siteDescription.trim().slice(0, 200) : DEFAULT_SITE_SETTINGS.siteDescription,
    siteLanguage: raw.siteLanguage === 'en' ? 'en' : 'zh-CN',
    timezone: typeof raw.timezone === 'string' && raw.timezone.trim() ? raw.timezone.trim() : DEFAULT_SITE_SETTINGS.timezone,
    themeScheme: DEFAULT_SITE_SETTINGS.themeScheme,
    themeMode: 'dark',
    glowLimit: 3,
    commentsGlobalEnabled,
    allowNewComments,
    commentsRequireApproval: typeof raw.commentsRequireApproval === 'boolean' ? raw.commentsRequireApproval : DEFAULT_SITE_SETTINGS.commentsRequireApproval,
    commentsRequireEmailVerification: typeof raw.commentsRequireEmailVerification === 'boolean' ? raw.commentsRequireEmailVerification : DEFAULT_SITE_SETTINGS.commentsRequireEmailVerification,
    emailNotifyOnComment: typeof raw.emailNotifyOnComment === 'boolean' ? raw.emailNotifyOnComment : DEFAULT_SITE_SETTINGS.emailNotifyOnComment,
    weeklyDataDigest: typeof raw.weeklyDataDigest === 'boolean' ? raw.weeklyDataDigest : DEFAULT_SITE_SETTINGS.weeklyDataDigest,
    autoBackupGithub: typeof raw.autoBackupGithub === 'boolean' ? raw.autoBackupGithub : DEFAULT_SITE_SETTINGS.autoBackupGithub,
    lastBackupTime: typeof raw.lastBackupTime === 'string' ? raw.lastBackupTime : DEFAULT_SITE_SETTINGS.lastBackupTime,
  };
}
