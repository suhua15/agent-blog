'use client';
// 粘贴 Markdown 源码时自动转换为排版节点
// 只接管纯文本且命中明确 Markdown 语法的粘贴；富文本、代码块内、图片文件仍走默认处理
import type { Ctx } from '@milkdown/kit/ctx';
import { editorViewCtx, parserCtx } from '@milkdown/kit/core';
import { Plugin } from '@milkdown/kit/prose/state';
import { Slice } from '@milkdown/kit/prose/model';
import { insert } from '@milkdown/kit/utils';
import { extractCodeBlockTitles } from './codeBlockTitle';

/** 行首块级语法：标题 / 引用 / 围栏 / 列表 / 表格行 / 分隔线 */
const BLOCK_SYNTAX = /^(?:#{1,6}\s+\S|>\s+\S|`{3,}|~{3,}|\s*(?:[-*+]|\d+\.)\s+\S|\|.*\||-{3,}\s*$)/m;

/** 行内语法：图片 / 链接 / 粗体 / 删除线 / 行内代码 */
const INLINE_SYNTAXES = [
  /!\[[^\]]*\]\([^)\s]+\)/,
  /\[[^\]]+\]\([^)\s]+\)/,
  /\*\*[^*\n]+\*\*/,
  /~~[^~\n]+~~/,
  /`[^`\n]+`/,
];

/** 判断纯文本是否像 Markdown 源码：至少命中一条块级或行内语法 */
export function looksLikeMarkdown(text: string): boolean {
  if (!text.trim()) return false;
  if (BLOCK_SYNTAX.test(text)) return true;
  return INLINE_SYNTAXES.some((pattern) => pattern.test(text));
}

/** 粗略提取 HTML 的文本内容，用于判断富文本是否只是纯文本的包装 */
function extractHtmlText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 行内转换：取首个块的行内内容替换选区，避免把所在段落拆开 */
function insertMarkdownInline(ctx: Ctx, markdown: string) {
  const view = ctx.get(editorViewCtx);
  const parsedDocument = ctx.get(parserCtx)(markdown);
  const firstBlock = parsedDocument?.content.firstChild;
  if (!firstBlock) return;
  view.dispatch(view.state.tr.replaceSelection(new Slice(firstBlock.content, 0, 0)).scrollIntoView());
}

/**
 * 创建 Markdown 粘贴插件
 * 返回 true 表示已接管本次粘贴，ProseMirror 不再插入原文
 */
export function createMarkdownPastePlugin(ctx: Ctx) {
  return new Plugin({
    props: {
      handlePaste(view, event) {
        const clipboardData = event.clipboardData;
        if (!clipboardData) return false;
        // 代码块内粘贴保持原文
        if (view.state.selection.$from.parent.type.name === 'code_block') return false;

        const text = clipboardData.getData('text/plain');
        if (!looksLikeMarkdown(text)) return false;
        // 已排好版的富文本（HTML 文本与纯文本不一致）交给 ProseMirror，只有纯文本包装才自己转
        const html = clipboardData.getData('text/html');
        if (html && extractHtmlText(html) !== text.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim()) return false;

        try {
          // 代码块标题按 DOM 物理顺序消费，粘贴块无法定位，先洗掉避免语言标识非法
          const { cleanMarkdown } = extractCodeBlockTitles(text);
          const inline = !cleanMarkdown.includes('\n') && !BLOCK_SYNTAX.test(cleanMarkdown);
          if (inline) {
            insertMarkdownInline(ctx, cleanMarkdown);
          } else {
            insert(cleanMarkdown, false)(ctx);
          }
          return true;
        } catch (error) {
          console.error('[markdown paste] 转换失败，回退默认粘贴', error);
          return false;
        }
      },
    },
  });
}
