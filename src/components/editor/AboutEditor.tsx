'use client';
// about_me 内容编辑器：表单编辑 → 实时终端预览 → 导出 JSON
// 数据自动保存在 localStorage('suhua.about-edit')，导出的 JSON 可直接粘贴进 data/about.ts
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TerminalLine, TerminalSegment } from '@/types';
import { ABOUT } from '@/data/about';
import TerminalBlock from '@/components/terminal/TerminalBlock';
import Spinner from '@/components/ui/Spinner';
import NumberInput from '@/components/ui/NumberInput';
import Select from '@/components/ui/Select';
import { toast } from '@/components/ui/Toast';
import styles from './AboutEditor.module.css';

const TYPE_OPTIONS: Array<{ value: NonNullable<TerminalSegment['type']> | ''; label: string }> = [
  { value: '', label: '正文' },
  { value: 'comment', label: '注释' },
  { value: 'keyword', label: '关键字' },
  { value: 'command', label: '命令' },
  { value: 'string', label: '强调' },
  { value: 'highlight', label: '高亮' },
];

export default function AboutEditor() {
  const [lines, setLines] = useState<TerminalLine[]>(ABOUT);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  // 从数据库加载（SSR 安全：只在客户端执行）；数据库为空则回退 mock
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/about');
        if (res.ok) {
          const data = (await res.json()) as TerminalLine[];
          if (Array.isArray(data) && data.length) setLines(data);
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  // 本地草稿自动保存（仅浏览器，防误关丢失）
  useEffect(() => {
    try {
      localStorage.setItem('suhua.about-edit', JSON.stringify(lines));
    } catch {
      /* ignore */
    }
  }, [lines]);

  // 保存到数据库
  async function saveToDb() {
    setSaveState('saving');
    try {
      const res = await fetch('/api/about', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(exportLines()),
      });
      setSaveState(res.ok ? 'saved' : 'error');
    } catch {
      setSaveState('error');
    }
    setTimeout(() => setSaveState('idle'), 2000);
  }

  /* ---------- 行操作 ---------- */
  function updateLine(i: number, patch: Partial<TerminalLine>) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }
  function addLine(i: number) {
    setLines((prev) => [...prev.slice(0, i + 1), { segments: [{ text: '' }] }, ...prev.slice(i + 1)]);
  }
  function removeLine(i: number) {
    setLines((prev) => prev.filter((_, idx) => idx !== i));
  }
  function moveLine(i: number, dir: -1 | 1) {
    setLines((prev) => {
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  /* ---------- 片段操作 ---------- */
  function updateSegment(lineIdx: number, segIdx: number, patch: Partial<TerminalSegment>) {
    setLines((prev) =>
      prev.map((l, idx) =>
        idx === lineIdx
          ? { ...l, segments: (l.segments ?? []).map((s, j) => (j === segIdx ? { ...s, ...patch } : s)) }
          : l,
      ),
    );
  }
  function addSegment(lineIdx: number) {
    setLines((prev) =>
      prev.map((l, idx) => (idx === lineIdx ? { ...l, segments: [...(l.segments ?? []), { text: '' }] } : l)),
    );
  }
  function removeSegment(lineIdx: number, segIdx: number) {
    setLines((prev) =>
      prev.map((l, idx) =>
        idx === lineIdx ? { ...l, segments: (l.segments ?? []).filter((_, j) => j !== segIdx) } : l,
      ),
    );
  }

  /* ---------- 导出：去掉空 type，输出可直接粘贴的 TS 结构 ---------- */
  function exportLines() {
    return lines.map((line) => {
      const l: Record<string, unknown> = { ...line };
      if (l.segments) {
        l.segments = (l.segments as TerminalSegment[]).map(({ type, ...rest }) => (type ? { ...rest, type } : rest));
      }
      return l;
    });
  }

  function copyJson() {
    navigator.clipboard.writeText(JSON.stringify(exportLines(), null, 2)).then(() => {
      toast.success('已复制到剪贴板');
    });
  }

  return (
    <div className={styles.page}>
      <div className={styles.layout}>
        {/* ===== 左侧：编辑表单 ===== */}
        <section className={styles.editor}>
          {lines.map((line, i) => (
            <div className={styles.lineCard} key={i}>
              <div className={styles.lineHead}>
                <span className={styles.lineNo}># 行 {i + 1}</span>
                <span className={styles.lineOps}>
                  <button onClick={() => moveLine(i, -1)} disabled={i === 0} title="上移">
                    <ArrowUp size={14} strokeWidth={2} />
                  </button>
                  <button onClick={() => moveLine(i, 1)} disabled={i === lines.length - 1} title="下移">
                    <ArrowDown size={14} strokeWidth={2} />
                  </button>
                  <button onClick={() => addLine(i)} title="在此行后插入">
                    +行
                  </button>
                  <button className={styles.danger} onClick={() => removeLine(i)} title="删除此行">
                    <X size={14} strokeWidth={2} />
                  </button>
                </span>
              </div>

              <div className={styles.lineProps}>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={!!line.blank}
                    onChange={(e) => updateLine(i, { blank: e.target.checked })}
                  />
                  空行
                </label>
                <label>
                  缩进
                  <NumberInput
                    className={styles.numberInput}
                    ariaLabel="缩进"
                    value={line.indent ?? 0}
                    disabled={!!line.blank}
                    onChange={(next) => updateLine(i, { indent: Number.isFinite(next) ? next : 0 })}
                  />
                </label>
                <label>
                  注释列
                  <NumberInput
                    className={styles.numberInput}
                    ariaLabel="注释列"
                    placeholder="0=不对齐"
                    value={line.commentCol ?? 0}
                    disabled={!!line.blank}
                    onChange={(next) =>
                      updateLine(i, { commentCol: Number.isFinite(next) && next !== 0 ? next : undefined })
                    }
                  />
                </label>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={!!line.cursor}
                    disabled={!!line.blank}
                    onChange={(e) => updateLine(i, { cursor: e.target.checked })}
                  />
                  行尾光标
                </label>
              </div>

              {!line.blank && (
                <div className={styles.segments}>
                  {(line.segments ?? []).map((seg, j) => (
                    <div className={styles.segmentRow} key={j}>
                      <input
                        className={styles.segmentText}
                        value={seg.text}
                        placeholder="片段内容…"
                        onChange={(e) => updateSegment(i, j, { text: e.target.value })}
                      />
                      <Select
                        className={styles.segmentType}
                        ariaLabel="片段类型"
                        value={seg.type ?? ''}
                        options={TYPE_OPTIONS}
                        onChange={(next) =>
                          updateSegment(i, j, {
                            type: next ? (next as TerminalSegment['type']) : undefined,
                          })
                        }
                      />
                      <button className={styles.danger} onClick={() => removeSegment(i, j)}>
                        <X size={14} strokeWidth={2} />
                      </button>
                    </div>
                  ))}
                  <button className={styles.addSegmentButton} onClick={() => addSegment(i)}>
                    + 添加片段
                  </button>
                </div>
              )}
            </div>
          ))}

          <button className={styles.addLine} onClick={() => addLine(lines.length - 1)}>
            + 添加行
          </button>
        </section>

        {/* ===== 右侧：实时预览 ===== */}
        <aside className={styles.preview}>
          <h2 className={styles.colTitle}>实时预览</h2>
          <TerminalBlock lines={lines} />
        </aside>
      </div>

      {/* ===== 底部：保存到数据库 + 导出 ===== */}
      <section className={styles.output}>
        <div className={styles.outputHead}>
          <h2>保存到数据库 · 导出 JSON</h2>
          <div className={styles.outputActions}>
            <span
              className={
                saveState === 'saved'
                  ? `${styles.saveState} ${styles.ok}`
                  : saveState === 'error'
                    ? `${styles.saveState} ${styles.err}`
                    : styles.saveState
              }
            >
              {saveState === 'saving' ? (
                <>
                  <Spinner size={12} /> 保存中
                </>
              ) : saveState === 'saved' ? (
                '✔ 已保存到数据库'
              ) : saveState === 'error' ? (
                '✕ 保存失败'
              ) : (
                ''
              )}
            </span>
            <button className={styles.saveButton} onClick={saveToDb} disabled={saveState === 'saving'}>
              {saveState === 'saving' ? (
                <>
                  <Spinner size={14} /> 保存中
                </>
              ) : (
                '保存到数据库'
              )}
            </button>
            <button className={styles.copyButton} id="copy-json" onClick={copyJson}>
              复制 JSON
            </button>
          </div>
        </div>
        <pre className={styles.json}>{JSON.stringify(exportLines(), null, 2)}</pre>
      </section>
    </div>
  );
}
