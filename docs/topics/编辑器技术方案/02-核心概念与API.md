# 02 · 核心概念与 API（主题 A–E）

> [返回专题入口](index.md) · 上一篇：[01-快速上手](01-快速上手.md) · 下一篇：[03-博客接入实战](03-博客接入实战.md)

本篇按**主题 A–E**讲解 [01-快速上手](01-快速上手.md) 示例代码背后的知识点：先建立心智模型，再一层层往上。最后附关键 API 速查表。

---

## 主题 A｜编辑器是什么、内容放哪（先建立心智模型）

### A1. 内容不进 React state（最重要的一条）
Milkdown 底层是 **ProseMirror**。你打字时内容存进 ProseMirror 的文档对象（doc），**不触发 React 重渲染**（这也是它比 `<textarea>` 流畅成千上万倍的原因）。所以：
- **不能**用 `useState` 去 hold 编辑器内容，也不能像 textarea 那样改 `value`。
- 读写内容只能通过 **Command**：读 `getMarkdown()`、写 `replaceAll(md)`。

### A2. `Editor.make()` 和 `get()` 是同一个吗？
**是同一个对象**，区别只在"生命阶段"：

```
Editor.make()             // 创建实例（builder 态，未加载插件）
  .use(...).config(...)   // 都返回 this（同一实例），只挂插件/配置
  返回给 useEditor
  ↓ Milkdown 对它 .create() 完成加载
get()                     // 返回的仍是【同一实例】，但已加载完（loading true→false）
```

- factory 里 `const editor = Editor.make()` 与之后 `get()` 是**同一引用**；`useEditor` 只接管它的生命周期。
- 所以必须等 `loading=false` 再用 `get()`——未启动时调 `.action()` 不安全。

### A3. 就绪后才能碰：`loading` 与 `if (!editor)` 判空
```ts
if (loading || readyRef.current) return;   // loading=true → 第一行就 return
const editor = get();                      // 能执行到这里时 loading 已 false
if (!editor) return;                       // 这才是窄化+兜底，不是"再查未就绪"
```
- `loading=true` 时第一行就 return，**不会**执行到 `if (!editor)`。
- `get()` 的类型是 `() => Editor | undefined`，**TS 强制先判空**才能 `.action()`（报「possibly undefined」）；`!editor` 是**防崩溃的保险**（万一某帧 `loading` 已 false 但实例没挂上，安全退出）。

---

## 主题 B｜拿到编辑器：`MilkdownProvider` + `useEditor`

### B1. 最外层必须包 `MilkdownProvider`
`useEditor` 和 `<Milkdown/>` 靠这个 Provider 的 React Context 通信；少了它编辑器起不来。

### B2. `useEditor` 只返回 `{ loading, get }`
- `loading`：初始化是否完成。`true` 期间 `get()` 返回 `undefined`——**一定要等 `loading=false` 再碰编辑器**。
- `get()`：返回编辑器实例。
- **注意**：这里**没有** `editor` 字段（网上 `const { editor, ... } = useEditor(...)` 是错的）。

### B3. `useEditor` 的回调长这样：`(root) => Editor`
参数 `root` 是 `<Milkdown/>` 准备好的 DOM 容器；你在回调里 `Editor.make()` 创建、配置、返回它。

---

## 主题 C｜配置编辑器：`editor.config` + 插件

### C1. `nord` 放 `.config(nord)`，链式合法
`nord` 的类型是 `(ctx: Ctx) => void`——它**不是** `MilkdownPlugin`，而是正好匹配 `config` 期望的 `Config = (ctx: Ctx) => void`。所以：
- **官方写法（最干净）**：`.config(nord)`，且可 `.config(...).config(...).use(...)` 链式（见 [01-快速上手 · 2.1](01-快速上手.md)）。
- 若像本项目仓库用 `.use(nord)`，则因它不是 `MilkdownPlugin` 而要 `nord as never`（见主题 E）。
```ts
// 官方链式：nord 走 config，真正的插件走 use
Editor.make().config(nord).config((ctx) => { ctx.set(rootCtx, root); }).use(commonmark).use(gfm)
// 也可改成语句式（等价）：const e = Editor.make(); e.config(nord); e.config((ctx)=>{...}); return e.use(commonmark)
```

### C2. `ctx` 是什么 + `rootCtx` 挂载点
`ctx` 是 **Milkdown 的上下文对象（Ctx）**——贯穿所有插件/配置回调的共享注册表，管理具名 **slice**（如 `rootCtx`、`listenerCtx`）。config 里对它做 `get`/`set`。

本示例各回调参数一览：

| 回调 | 参数 | 类型 | 说明 | 示例里的用途 |
|---|---|---|---|---|
| `useEditor((root) => {...})` | `root` | `HTMLElement` | `<Milkdown/>` 准备好的 DOM 容器 | 必须 `ctx.set(rootCtx, root)` |
| `.config((ctx) => {...})` | `ctx` | `Ctx` | Milkdown 上下文对象 | 读写 slice 的唯一入口 |
| `markdownUpdated((_ctx, md) => {...})` | 实参共 3 个 | `(ctx, markdown, prevMarkdown)` | `ctx: Ctx`、`markdown: string`（最新）、`prevMarkdown: string`（上一次） | 用 `markdown` 做实时字数/预览 |

`ctx` 的常用方法：

| 方法 | 签名 | 说明 | 示例 |
|---|---|---|---|
| `ctx.set(slice, value)` | `(slice, value) => this` | 给 slice 赋值 | `ctx.set(rootCtx, root)` |
| `ctx.get(slice)` | `(slice) => T` | 读 slice 的值 | `ctx.get(listenerCtx)` → `ListenerManager` |
| `ctx.update(fn)` | `(fn) => this` | 回调拿当前值、返回新值 | `ctx.update(某slice, prev => next)` |

> `ctx` 还有 `inject`/`receive`/`getTiming` 等用于插件定义与加载时机，常规配置不碰。两个用到的 slice key：`rootCtx`（`@milkdown/kit/core`）、`listenerCtx`（`@milkdown/kit/plugin/listener`）。

### C3. `listener` 实时监听（字数统计/预览/自动保存都靠它）
`ctx.get(listenerCtx).markdownUpdated((ctx, md, prev) => {...})`：每次编辑都会触发，`md` 是最新序列化好的 Markdown。用它把内容实时抛给父组件。

### C4. 为什么统一从 `@milkdown/kit/*` 导入
`@milkdown/react` 的类型基准是 `@milkdown/kit/*`（它内部 `import type { Editor } from '@milkdown/kit/core'`）。统一 `@milkdown/kit/{core,preset/commonmark,preset/gfm,utils,plugin/listener}` 导入，能和 react 类型对齐，避免 `Editor`/`config`/`use` 因跨包名义类型混淆。kit 只是"再导出"桶，运行时代码来自 `@milkdown/core` 等，所以两者都要装。

---

## 主题 D｜读写内容：命令

### D1. 载入：`replaceAll`
把一段 Markdown 灌进编辑器（就绪后调）。因为编辑器是 ProseMirror 对象，不能改 `value`，必须用命令：
```ts
editor.action(replaceAll('# 标题\n\n正文'))
```
`replaceAll` 把 Markdown **解析**成文档并替换。

### D2. 取内容：`getMarkdown`
把 ProseMirror doc **序列化**成规范化 Markdown。保存前务必从实例取，而不是从 React state 取：
```ts
const md = editor.action(getMarkdown()) ?? '';   // ?? '' 兜底：loading 时 editor 可能为空
```

### D3. 命令：无 payload vs 带 payload
- **无 payload**：`editor.action(toggleStrongCommand)`（粗体、斜体等）。
- **带 payload**：level 是**第二参数**，不是调用传参：
  ```ts
  // ❌ 错误：wrapInHeadingCommand(1)
  // ✅ 正确：把 1 作为 action 的第二参数
  editor.action(wrapInHeadingCommand, 1)   // H1
  editor.action(wrapInHeadingCommand, 2)   // H2
  editor.action(wrapInHeadingCommand, 3)   // H3
  ```
  因为 `wrapInHeadingCommand` 类型是 `$Command<number>`。
- **TS 参数个数坑**：`editor.action` 的类型只声明 1 个参数，直接写 `(cmd, level)` 会报 `Expected 1 arguments, but got 2`。通常封装 `runCommand` 强转：
  ```ts
  function runCommand(command, payload) {
    const editor = editorRef.current;
    if (!editor) return;
    (editor.action as (c: unknown, p?: unknown) => unknown)(command, payload);
  }
  ```

---

## 主题 E｜类型坑（编译不改、只补类型）

| 坑 | 现象 | 修法 |
|---|---|---|
| 把 `nord` 放进 `.use()`（⑤） | `Type 'void' is not assignable to type 'CtxRunner'` | 改 `.config(nord)`（官方）；或 `.use(nord as never)` |
| `editor.action(cmd, level)` | `Expected 1 arguments, but got 2` | 经 `runCommand` 强转 action |

> 说明：`.config(...).use(...)` **链式本身合法**（官方 [01-快速上手 · 2.1](01-快速上手.md) 就用它）；之前那段"config 链式会误报"其实是 `.use(nord)` 的类型问题——`nord` 不是 `MilkdownPlugin`，放 `.config(nord)` 即可。

> 一句话：`!editor` 不是"再判断一次未就绪"，而是 **TS 窄化 `Editor | undefined` + 防崩溃的保险**；正常情况下 `loading=false` 时 `get()` 必有值。

## 关键 API 速查表

| 你要做的 | 怎么写 | 从哪导入 |
|---|---|---|
| 包一层 | `<MilkdownProvider>` | `@milkdown/react` |
| 创建编辑器 | `useEditor((root) => Editor.make()...)` 返回 `{ loading, get }` | `@milkdown/react` |
| 渲染本体 | `<Milkdown />`（无 props） | `@milkdown/react` |
| 弄挂载点 | `ctx.set(rootCtx, root)` | `@milkdown/kit/core` |
| 实时监听 | `ctx.get(listenerCtx).markdownUpdated((_, md) => ...)` | `@milkdown/kit/plugin/listener` |
| 载入内容 | `editor.action(replaceAll(md))` | `@milkdown/kit/utils` |
| 取内容 | `editor.action(getMarkdown())` | `@milkdown/kit/utils` |
| 主题 | `.use(nord as never)` + `import '@milkdown/theme-nord/style.css'` | `@milkdown/theme-nord` |
| 语法 | `.use(commonmark).use(gfm)` | `@milkdown/kit/preset/*` |
