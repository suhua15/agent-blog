import styles from "./SectionHeading.module.css";

interface SectionHeadingProps {
  hash: string;
  title: string;
  path: string;
}

/** 区块标题：# 金色井号 + 标题 + 路径 + 渐变分隔线 */
export default function SectionHeading({ hash, title, path }: SectionHeadingProps) {
  return (
    <div className={styles.head}>
      <span className={styles.hash}>{hash}</span>
      <h2 className={styles.title}>{title}</h2>
      <span className={styles.path}>{path}</span>
    </div>
  );
}
