import { ArrowDown } from 'lucide-react';
import type { Stat } from '@/types';
import Button from '@/components/ui/Button';
import TypedHero from './TypedHero';
import styles from './index.module.css';

/** 首页 Hero：命令提示 + 大标题 + 打字机 + 统计条 + CTA */
export default function HeroSection({
  showProjects,
  stats,
  phrases,
}: {
  showProjects: boolean;
  stats: Stat[];
  phrases: string[];
}) {
  return (
    <section className={styles.hero} id="top">
      <div className={styles.prompt}>
        <span className={styles.p1}>$</span> whoami <span className={styles.c}># 我是谁</span>
      </div>
      <h1 className={styles.title}>
        suhua.site
        <span className={styles.cursor} />
      </h1>
      <p className={styles.sub}>
        <TypedHero phrases={phrases} />
      </p>

      <div className={styles.stats}>
        {stats.map((stat) => (
          <div className={styles.stat} key={stat.label}>
            <div className={styles.num}>
              <em>{stat.num}</em>
              {stat.suffix}
            </div>
            <div className={styles.lbl}>{stat.label}</div>
          </div>
        ))}
      </div>

      <div className="cta-row">
        <Button variant="primary" href="#articles">
          阅读文章 <ArrowDown size={14} strokeWidth={2} />
        </Button>
        {showProjects && <Button href="#projects">查看项目</Button>}
        <Button href="#contact">联系我</Button>
      </div>
    </section>
  );
}
