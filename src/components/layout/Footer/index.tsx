import { site } from '@/config/site';
import styles from './index.module.css';

export default function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={`wrap ${styles.inner}`}>
        <div className={styles.left}>
          © 2026 <b>{site.name}</b> — {site.footer.left}
        </div>
        <div className={styles.right}>
          {/*{site.footer.right.map((item) => (*/}
          {/*  <a key={item.label} href={item.href}>{item.label}</a>*/}
          {/*))}*/}
        </div>
      </div>
    </footer>
  );
}
