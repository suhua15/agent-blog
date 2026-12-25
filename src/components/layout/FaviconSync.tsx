'use client';
// favicon 随主题：只响应 <html data-theme> 变化，更新所有 rel=icon 的 href（防重复 link 场景）
// icon link 由 layout 内联脚本唯一创建（非 metadata 生成）→ Next 导航不会重写，无闪烁
import { useEffect } from 'react';

const ICONS: Record<string, string> = {
  dark: '/logo-mark.svg',
  light: '/logo-mark-light.svg',
};

export default function FaviconSync() {
  useEffect(() => {
    function apply() {
      const theme =
        document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const href = ICONS[theme];
      document.querySelectorAll('link[rel="icon"]').forEach((link) => {
        if (link.getAttribute('href') !== href) {
          link.setAttribute('href', href);
        }
      });
    }

    apply();

    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    return () => observer.disconnect();
  }, []);

  return null;
}
