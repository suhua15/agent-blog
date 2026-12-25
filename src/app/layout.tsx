import type { Metadata } from 'next';
import './globals.css';
import FaviconSync from '@/components/layout/FaviconSync';
import { ToastContainer } from '@/components/ui/Toast';

export const metadata: Metadata = {
  title: 'suhua.site — 极简终端风格博客',
  description: '全栈开发者 · 开源爱好者 · 终身学习者。记录工程、设计与终端美学的思考。',
  // 注意：不声明 metadata.icons —— 手工 <link id="theme-icon"> 由我们全权控制，
  // 避免 Next 客户端导航重写 icon link（导致主题切换时 favicon 闪烁）
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function () {
              try {
                var light = localStorage.getItem('suhua.theme') === 'light';
                if (light) document.documentElement.setAttribute('data-theme', 'light');
                // icon link 的唯一创建者：先查重、复用首个，多余的去重，缺失才创建
                var links = document.querySelectorAll('link[rel="icon"]');
                var icon = null;
                for (var i = 0; i < links.length; i++) {
                  if (!icon) { icon = links[i]; }
                  else { links[i].parentNode.removeChild(links[i]); }
                }
                if (!icon) {
                  icon = document.createElement('link');
                  icon.rel = 'icon';
                  document.head.appendChild(icon);
                }
                icon.setAttribute('href', light ? '/logo-mark-light.svg' : '/logo-mark.svg');
              } catch (e) {}
            })();`,
          }}
        />
      </head>
      <body>
        <div className="bg-grid" />
        {/* 主题切换时更新 icon（只响应 data-theme 变化，不监听导航） */}
        <FaviconSync />
        <ToastContainer />
        {children}
      </body>
    </html>
  );
}
