import type { TerminalLine } from "@/types";
import styles from "./TerminalBlock.module.css";

interface TerminalBlockProps {
  lines: TerminalLine[];
  title?: string;
}

/** 伪终端窗口：AboutSection 与 about 编辑器预览共用 */
export default function TerminalBlock({ lines, title = "zsh — 80×24 — README.md" }: TerminalBlockProps) {
  return (
    <div className={styles.term}>
      <div className={styles.bar}>
        <div className="tlights">
          <i></i><i></i><i></i>
        </div>
        <span className={styles.ttl}>{title}</span>
      </div>
      <div className={styles.body}>
        {lines.map((line, i) => (
          <span
            className={styles.ln}
            key={i}
            style={line.indent ? { paddingLeft: `${line.indent}ch` } : undefined}
          >
            {line.blank ? (
              "\u00A0" // 空行 → 渲染不换行空格（产生可见高度）
            ) : line.commentCol ? (
              /* 列对齐模式：非注释片段包进定宽盒，注释从第 commentCol 列开始 */
              <>
                <span className={styles.alignBox} style={{ width: `${line.commentCol}ch` }}>
                  {(line.segments ?? [])
                    .filter((seg) => seg.type !== "comment")
                    .map((seg, j) => (
                      <span key={j} className={seg.type ? styles[seg.type] : undefined}>
                        {seg.text}
                      </span>
                    ))}
                </span>
                {(line.segments ?? [])
                  .filter((seg) => seg.type === "comment")
                  .map((seg, j) => (
                    <span key={j} className={styles.comment}>
                      {seg.text}
                    </span>
                  ))}
              </>
            ) : (
              (line.segments ?? []).map((seg, j) => (
                <span key={j} className={seg.type ? styles[seg.type] : undefined}>
                  {seg.text}
                </span>
              ))
            )}
            {line.cursor && <span className={styles.cursor} />}
          </span>
        ))}
      </div>
    </div>
  );
}
