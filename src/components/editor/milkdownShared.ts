// 共享的 Milkdown 核心配置与扩展
// 为前台阅读器（MilkdownViewer）与后台编辑器（MilkdownWrapper）提供统一的 CodeMirror 与插件装配
import type { Ctx } from '@milkdown/kit/ctx';
import { remarkStringifyOptionsCtx, remarkPluginsCtx } from '@milkdown/kit/core';
import {
  codeBlockConfig,
  defaultConfig as defaultCodeBlockConfig,
} from '@milkdown/kit/component/code-block';
import { detailsRemarkPlugin, detailsStringifyHandler } from './details';
import { imageAttr } from '@milkdown/kit/preset/commonmark';
import { languages as codeMirrorLanguages } from '@codemirror/language-data';
import { oneDark } from '@codemirror/theme-one-dark';
import { keymap, lineNumbers, type EditorView } from '@codemirror/view';
import { toast } from '@/components/ui/Toast';

/**
 * 代码块内的 Ctrl/⌘+A 只选当前代码块的代码，不选整篇文章。
 * CodeMirror 侧没装 defaultKeymap（Mod-a 无绑定），按键会漏到浏览器 → 选中的是 ProseMirror 整篇内容。
 * 返回 true 即 CodeMirror 自己 preventDefault；选区经 nodeView 的 forwardUpdate 同步回 ProseMirror。
 */
function selectCodeBlockContent(target: EditorView): boolean {
  const { doc } = target.state;
  target.dispatch({ selection: { anchor: 0, head: doc.length }, scrollIntoView: true });
  return true;
}

/**
 * 统一配置图片节点的渲染属性
 * 语雀等图床开防盗链：带 Referer 直接 403 → 正文图片加载失败；一律不发 Referer
 */
export function configureSharedImage(ctx: Ctx) {
  ctx.set(imageAttr.key, () => ({ referrerpolicy: 'no-referrer' }));
}

/**
 * 统一配置 Milkdown 官方 CodeMirror 代码块组件
 * 注入统一的语言列表、One Dark 扩展、行号与复制成功反馈
 */
export function configureSharedCodeBlock(ctx: Ctx) {
  ctx.set(codeBlockConfig.key, {
    ...defaultCodeBlockConfig,
    languages: codeMirrorLanguages,
    extensions: [oneDark, lineNumbers(), keymap.of([{ key: 'Mod-a', run: selectCodeBlockContent }])],
    copyText: '',
    copyIcon: '',
    expandIcon: '',
    // 清空按钮的默认字符 ⌫ 在 12px 下看不清，图标改由 MilkdownContent.module.css 用 mask 绘制
    clearSearchIcon: '',
    searchIcon: '',
    searchPlaceholder: '搜索语言…',
    noResultText: '未找到语言',
    onCopy: () => {
      toast.success('复制成功');
    },
  });
}

/**
 * 注册折叠块的解析与序列化：
 * 解析插件必须走 config（ConfigReady 早于 SchemaReady），序列化靠 remark-stringify 自定义 handler
 */
export function configureSharedDetails(ctx: Ctx) {
  ctx.update(remarkPluginsCtx, (plugins) => [...plugins, { plugin: detailsRemarkPlugin, options: {} }]);
  ctx.update(remarkStringifyOptionsCtx, (options) => {
    // remark-stringify 的 handlers 键是 mdast 字面量联合类型，自定义节点只能绕开索引签名
    const handlers: Record<string, unknown> = { ...options.handlers, details: detailsStringifyHandler };
    return { ...options, handlers: handlers as unknown as typeof options.handlers };
  });
}
