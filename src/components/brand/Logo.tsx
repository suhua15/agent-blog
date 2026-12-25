import styles from './Logo.module.css';

interface LogoProps {
  size?: number;
  className?: string;
}

/**
 * 站点 Logo mark（终端窗口 + 提示符 > + 呼吸光标）
 * 内联 SVG，颜色全部走主题 CSS 变量（var(--accent) 等）→ 深浅主题自动换色
 */
export default function Logo({ size = 32, className }: LogoProps) {
  return (
    <svg viewBox="0 0 512 512" width={size} height={size} className={className} role="img" aria-label="suhua.site">
      <defs>
        <filter id="logo-glow" x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="10" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* 终端窗口 */}
      <rect x="30" y="30" width="452" height="452" rx="100" className={styles.tile} />
      <rect x="30" y="30" width="452" height="452" rx="100" fill="none" strokeWidth="4" className={styles.tileStroke} />
      <rect x="40" y="40" width="432" height="432" rx="86" fill="none" strokeWidth="2" className={styles.innerStroke} />

      {/* 红绿灯（走主题语义色） */}
      <circle cx="79" cy="92" r="17" className={styles.dotDanger} />
      <circle cx="123" cy="92" r="17" className={styles.dotWarn} />
      <circle cx="167" cy="92" r="17" className={styles.dotAccent} />
      {/* 标题分隔线 */}
      <rect x="74" y="132" width="364" height="3" rx="1.5" className={styles.innerStroke} />

      {/* 提示符 >（辉光） */}
      <g filter="url(#logo-glow)">
        <path
          d="M 210 252 L 254 292 L 210 332"
          fill="none"
          strokeWidth="26"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={styles.chevron}
        />
      </g>

      {/* 光标（呼吸闪烁） */}
      <g filter="url(#logo-glow)">
        <rect x="284" y="248" width="26" height="88" rx="12" className={styles.cursor}>
          <animate attributeName="opacity" values="1;0;1" dur="1.1s" repeatCount="indefinite" />
        </rect>
      </g>
    </svg>
  );
}
