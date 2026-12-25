'use client';
// Milkdown 前台只读渲染器（与后台编辑器共享 @milkdown/theme-nord + CodeMirror 代码块）
// 禁用编辑与拖拽（editable: () => false），纯用于前台 Markdown 所见即所得同款渲染
import { useEffect, useRef, useState } from 'react';
import { Editor, rootCtx, editorViewOptionsCtx } from '@milkdown/kit/core';
import { nord } from '@milkdown/theme-nord';
import { useEditor, useInstance, Milkdown, MilkdownProvider } from '@milkdown/react';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import { replaceAll } from '@milkdown/kit/utils';
import { editorViewCtx } from '@milkdown/kit/core';
import type { EditorView } from '@milkdown/kit/prose/view';
import { codeBlockComponent } from '@milkdown/kit/component/code-block';
import { cn } from '@/lib/utils/classNames';
import { configureSharedCodeBlock, configureSharedDetails, configureSharedImage } from './milkdownShared';
import { detailsContentSchema, detailsKeymap, detailsSchema, detailsSummarySchema, detailsView } from './details';
import { extractCodeBlockTitles, registerCodeBlockTitleObserver } from './tools';
import '@milkdown/theme-nord/style.css';
import contentStyles from './MilkdownContent.module.css';
import styles from './MilkdownViewer.module.css';

interface MilkdownViewerProps {
  content: string;
  onReady?: () => void;
}

function ViewerEditor({ content, onReady }: MilkdownViewerProps) {
  const readyRef = useRef(false);
  const titlesRef = useRef<string[]>([]);
  const titleObserverRef = useRef<{
    disconnect: () => void;
    resetInitialTitles: (newTitles: string[]) => void;
  } | null>(null);
  const onReadyRef = useRef(onReady);

  const [initialData] = useState(() => {
    return extractCodeBlockTitles(content);
  });

  useEffect(() => {
    titlesRef.current = [...initialData.titles];
  }, [initialData]);

  useEffect(() => {
    onReadyRef.current = onReady;
  });

  useEditor((root) =>
    Editor.make()
      .config(nord)
      .config((ctx) => {
        ctx.set(rootCtx, root);
        // 配置为只读模式
        ctx.set(editorViewOptionsCtx, {
          editable: () => false,
        });
        // 注入与后台完全一致的 CodeMirror 代码块配置
        configureSharedCodeBlock(ctx);
        configureSharedImage(ctx);
        configureSharedDetails(ctx);
      })
      .use(commonmark)
      .use(gfm)
      .use(detailsSummarySchema)
      .use(detailsContentSchema)
      .use(detailsSchema)
      .use(detailsView)
      .use(detailsKeymap)
      .use(codeBlockComponent),
  );

  const [loading, getEditor] = useInstance();

  useEffect(() => {
    if (loading || readyRef.current) return;
    const editor = getEditor();
    if (!editor) return;
    readyRef.current = true;
    if (initialData.cleanMarkdown) {
      editor.action(replaceAll(initialData.cleanMarkdown));
    }
    onReadyRef.current?.();
  }, [loading, getEditor, initialData]);

  // 当外部传入的 content 变动时动态更新
  useEffect(() => {
    if (!readyRef.current) return;
    const editor = getEditor();
    if (!editor) return;
    const { cleanMarkdown, titles } = extractCodeBlockTitles(content);
    titlesRef.current = titles;
    titleObserverRef.current?.resetInitialTitles(titles);
    editor.action(replaceAll(cleanMarkdown));
  }, [content, getEditor]);

  // 监听并为前台阅读器的代码块挂载左上角只读标题标签
  useEffect(() => {
    if (loading) return;
    const editor = getEditor();
    if (!editor) return;
    const view = editor.action((ctx) => ctx.get(editorViewCtx)) as EditorView | undefined;
    if (!view) return;

    const offTitle = registerCodeBlockTitleObserver({
      containerElement: view.dom,
      isReadOnly: true,
      initialTitles: titlesRef.current,
    });
    titleObserverRef.current = offTitle;

    return () => {
      offTitle.disconnect();
    };
  }, [loading, getEditor]);

  return <Milkdown />;
}

export default function MilkdownViewer({ content, onReady }: MilkdownViewerProps) {
  return (
    <div className={cn(contentStyles.content, contentStyles.readOnly, styles.viewerContainer)}>
      <MilkdownProvider>
        <ViewerEditor content={content} onReady={onReady} />
      </MilkdownProvider>
    </div>
  );
}
