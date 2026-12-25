# Milkdown V7 接入方案 —— 所见即所得 Markdown 编辑器

> 返回 [文档顶层](../../index.md) · 姊妹专题：[编辑器工具栏](../编辑器工具栏/index.md)

本专题分两部分：**第一部分**用一间独立的最小例子把 Milkdown V7 的所有关键知识点先过一遍（适合第一次接触的人，不依赖任何业务）；**第二部分**再接入 suhua.site 博客后台（`ArticleEditor`）作为完整实例。

所有代码基于仓库**实际落地并验证通过**的版本：Next.js 16 + React 19 + pnpm，`@milkdown/*` 全部 **7.22.1**。

[官方仓库](https://github.com/Milkdown/milkdown)、[Next.js 接入官方教程](https://milkdown.dev/docs/recipes/nextjs)

---

## ⚡ 按需阅读快速路由（严禁全量读入）

为避免上下文膨胀，**开发或排查时只读对应单个文档**：

| 任务场景 | 推荐只读文件 | 核心内容 |
|---|---|---|
| 第一次接触 / 新建独立编辑器 | [01-快速上手.md](01-快速上手.md) | 依赖安装、官方极简版、带工具栏/载入/监听的完整版 |
| 理解心智模型 / 查 API / 命令怎么调 | [02-核心概念与API.md](02-核心概念与API.md) | 内容不走 React state、`useEditor`、`config` 与插件、`getMarkdown/replaceAll`、类型坑、API 速查表 |
| 改博客编辑器封装 / 保存载入接线 | [03-博客接入实战.md](03-博客接入实战.md) | `MilkdownWrapper` 完整封装、`ArticleEditor` 保存/载入改造、改动清单 |
| 排查白屏 / 切文章 / SSR / 改编辑器样式 | [04-注意点与样式适配.md](04-注意点与样式适配.md) | `key` 重挂、`loaded` 门控、SSR 结论、`:global` 样式、**鎏金配色对齐（§7.5）**、已知限制 |
| 报错速查 / 从零接入走查 | [05-常见坑与接入清单.md](05-常见坑与接入清单.md) | 常见坑总表、6 步接入步骤、自检清单 |

## 推荐阅读顺序（新手）

1. [01-快速上手.md](01-快速上手.md) —— 把官方极简示例跑起来
2. [02-核心概念与API.md](02-核心概念与API.md) —— 理解「doc 对象 + command」模型
3. [03-博客接入实战.md](03-博客接入实战.md) —— 对照仓库真实封装
4. [04-注意点与样式适配.md](04-注意点与样式适配.md) —— 避开时序与样式坑
5. [05-常见坑与接入清单.md](05-常见坑与接入清单.md) —— 报错时回来查

---

## 核心心智模型（速览）

1. **内容不进 React state**：Milkdown 底层是 ProseMirror，内容存在 doc 对象里，读写只能靠命令（`getMarkdown()` / `replaceAll(md)`），不能像 textarea 那样改 `value`。
2. **固定三件套**：`<MilkdownProvider>` 包外层 → `useEditor((root) => Editor.make()…)` 创建（只返回 `{ loading, get }`）→ `<Milkdown />` 渲染本体（无 props）。
3. **就绪后才能碰**：`loading=false` 且 `get()` 非空后再调 `editor.action(...)`；TS 上必须先判空。
4. **配置与插件分离**：`nord` 是 `Config` 走 `.config(nord)`；真正的插件（`commonmark`/`gfm`/`listener`）走 `.use(...)`。
5. **实时同步靠 listener**：`ctx.get(listenerCtx).markdownUpdated((_, md) => …)` 拿到每次变更的 markdown（字数统计/预览/自动保存都靠它）。
6. **博客侧两件额外的事**：封装对外只暴露 `handle { getMarkdown, replaceAll }`；编辑已有文章时用 `loaded` 门控等 fetch 完成再挂载编辑器。

---

> **一句话总结**：Milkdown 核心是"doc 对象"，读写全靠 `command`。装包装齐且 pin 同一版本；`MilkdownProvider + useEditor(返回 { loading, get }) + <Milkdown/>`；`Milkdown` 无 props；`config` 用语句式；`nord as never`；heading 的 level 走 `action(cmd, level)`；实时同步用 `listener`；保存 `getMarkdown()`、载入 `replaceAll()`。
