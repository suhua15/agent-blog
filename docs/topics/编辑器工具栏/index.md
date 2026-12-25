# 编辑器工具栏现状

> 返回 [文档顶层](../../index.md) · 子专题：[代码块](代码块.md)

目标：日常使用比肩语雀文档编辑器。当前实现集中在 `src/components/editor/MilkdownWrapper.tsx` + 配套 `MilkdownWrapper.module.css`。

---

## 一、现状：已装 Milkdown 插件清单

```
@milkdown/core / kit / react                 ← 核心 + React 绑定
@milkdown/preset-commonmark                  ← 基础 Markdown（标题、粗体、斜体、链接、列表、引用、水平线…）
@milkdown/preset-gfm                         ← GFM 扩展（删除线、表格、任务列表、fenced code block…）
@milkdown/theme-nord                         ← 主题（只渲染正文，工具栏自拼）
@milkdown/plugin-listener                    ← markdown 更新监听
@milkdown/plugin/history                     ← 撤销/重做（通过 kit 导入）
```

未安装：`plugin-slash`、`plugin-indent`、`plugin-table`（增强版）、`plugin-color`、`plugin-align`、`plugin-math`、`plugin-search`

---

## 二、当前工具栏功能（17 个按钮 + 标题下拉 + 字数显示，5 组竖线分隔）

| 分组 | 按钮 | Command | 激活态 |
|---|---|---|---|
| 撤销/重做 | Undo2 / Redo2 | `undoCommand` / `redoCommand` | — 有 disabled 态 |
| 行内格式 | Bold / Italic / Strikethrough / Code2 | `toggleStrong` / `toggleEmphasis` / `toggleStrikethrough` / `toggleInlineCode` | ✅ |
| 引用 & 资源 | Quote / Link2 / Image | `wrapInBlockquote` / `toggleLink`（popover） / `insertImage`（popover + 粘贴） | ✅ link 节点内高亮 |
| 代码块 & 水平线 | Code / Minus / ChevronsDownUp | `createCodeBlockCommand` / `insertHrCommand` / `insertDetailsCommand` | — |
| 标题 | Heading（下拉） | `wrapInHeading(0-6)` — 正文=0 用 `turnIntoText` | ✅ 当前级高亮 |
| 列表 & 表格 | List / ListOrdered / Table | `wrapInBulletList` / `wrapInOrderedList` / 光标位置 insert | ✅ 列表高亮 / — |
| 工具栏尾部 | 清除格式 / 字数 | `turnIntoTextCommand` — / `markdownUpdated` 实时计算 | — / — |

### 已知问题

> 2026-10 初稿列出的若干问题（表格插入位置、链接/图片 popover、工具栏 sticky、撤销/重做禁用态、激活态区分）已随后续改动修复；未修复项以源码为准。

---

## 三、快捷键映射（对齐语雀，待显式验证）

| 功能 | Mac | Windows/Linux | 状态 |
|---|---|---|---|
| 粗体 | Cmd+B | Ctrl+B | 待验证 |
| 斜体 | Cmd+I | Ctrl+I | 待验证 |
| 链接 | Cmd+K | Ctrl+K | 待验证 |
| 撤销 | Cmd+Z | Ctrl+Z | 待验证 |
| 重做 | Cmd+Shift+Z | Ctrl+Shift+Z / Ctrl+Y | 待验证 |
| 行内代码 | Cmd+E | Ctrl+E | 待验证 |
| 代码块 | 无默认 | 无默认 | 需自定义 |
| 删除线 | Cmd+Shift+X | Ctrl+Shift+X | 需自定义 |
| 左对齐 | Cmd+Shift+L | Ctrl+Shift+L | P3 对齐功能后 |
| 居中对齐 | Cmd+Shift+C | Ctrl+Shift+C | P3 对齐功能后 |
| 右对齐 | Cmd+Shift+R | Ctrl+Shift+R | P3 对齐功能后 |

---

## 四、表格行列操作（悬停「＋」/ 垃圾桶，2026-10-30）

对齐语雀：表格左侧留一条行条、上方留一条列条，鼠标悬停时浮出「＋」；点空白条选中整行/整列，同一位置换成垃圾桶。

- **插入**：悬停某行/列 → 行条/列条上的「＋」→ 在该行**下方**、该列**右侧**插一行/列；「＋」旁还会画一条鎏金提示线标出插入边界。
- **选中 + 删除**：点行条/列条**空白处**（不是「＋」）→ 整行/整列高亮（`prosemirror-tables` 的 `selectedCell` 装饰）→ 同一位置出现垃圾桶 → 点它删掉。删完选区收回邻近单元格。
- **禁区**：表头行不能删，也不能删到只剩表头（schema 是 `table_header_row table_row+`），此时垃圾桶置灰；选中覆盖整张表时按删表处理。

文件地图：`src/components/editor/tools/tableControls.ts`（插件视图：指针命中 → 悬浮层 DOM → 事务）、`tools/tableControls.module.css`（外观，图标走 CSS mask）、`MilkdownContent.module.css` 的 `.selectedCell` 规则（选中底色）。只在后台编辑器装配，前台阅读器不装。

两条布局前提（改尺寸前必看）：行条宽度吃的是 `.editor` 的 **16px 左内边距**，列条高度吃的是表格 **26px 上外边距** —— 调大任一处就会被滚动容器裁掉。删完不改选区的坑见 [`踩坑记录/01`](../踩坑记录/01-编辑器.md)。

---

## 五、技术选型参考

| 需求 | 方案 |
|---|---|
| 对齐/颜色/字号/下划线等 Markdown 原生不支持的功能 | 写入 HTML 标签或 `<span style>`，渲染层 ArticleReader 加 `rehype-raw` |
| 浮动工具栏 | ProseMirror `selectionchange` 事件 → 计算选区位置 → `position: absolute` 弹出 |
| 斜杠命令 | `@milkdown/plugin-slash`（官方维护） |
| 表格行列插入/删除 | 自写 `$prose` 插件视图（`tools/tableControls.ts`）：库只出 `addRow`/`addColumn`/`deleteRow`/`deleteColumn`，悬浮层与命中判定自己做；`@milkdown/components/table-block` 另起一套 nodeView，会推翻现有表格 CSS |
| 颜色面板 | 自定义 popover（项目已有鎏金/紫罗兰主题，颜色要对齐设计规范 `docs/design/00-配色方案说明.md`） |

---

## 六、折叠块（`::details`，2026-12-09）

语雀的折叠块是私有块，没有 Markdown 语法，导出即丢折叠；我们改用容器指令，正文里长这样：

```markdown
::details 什么是 Reconciler?

（正文，可放任意块：段落 / 列表 / 代码块 / 嵌套折叠块）

::
```

### 6.1 输入与序列化

- **输入**：正文里敲 `::details` + **空格** 立即变成折叠块，光标落在标题行；`:: details`（中间带空格）同样接受。收尾 `::` 不用手写，由块结构持有，保存时序列化补上。旧的 `:::details … :::` 写法仍能解析，保存时统一改写成 `::`。
- **标题行按 ↓（或 Enter）**：进正文第一块（已有空段落就聚焦它，否则在正文开头补一段）；折叠块收起时先自动展开，再落光标（否则光标会进 `display:none` 的内容）。
- **正文按 ↓**：只在自己**最后一行末尾**接管——后面没有块就在折叠块后补一段并进入，后面已有块则交回默认行为（移到下一个块）。块内中间位置按 ↓ 仍是默认换行。
- **标题行按 ↑**：折叠块是文档第一个块时，在它上面补一个段落并进入；上面已有内容则交回默认行为（跳到上一行）。
- **默认展开状态**：解析出来的折叠块默认**收起**（`attrs.open` 的 default 是 `false`，所以详情页读者看到的是折叠态）；编辑器里用空格触发或工具栏新建时显式传 `open: true`，建完就能直接写标题。打开旧文章时折叠块也是收起态，点箭头展开。
- **工具栏**：ChevronsDownUp「折叠块」按钮（`insertDetailsCommand`）。光标在**最外层空段落**时就地把它变成折叠块；否则在当前顶层块之后插入，不覆盖已有内容；插入后光标落在标题行。
- **为什么不用 `> `**：`> ` 是 `commonmark` 的 blockquote input rule，占掉它等于废掉全站引用。Obsidian 那套 `> [!details]-` 是私有扩展，同样寄生在引用语义上。
- **为什么不用 `<details>` HTML**：Milkdown 没有 raw HTML 节点，要做就得再造一个节点 + 白名单 sanitize，成本不比自定义节点低，编辑态还只能看源码。

### 6.2 文件地图

| 文件 | 角色 |
|---|---|
| `editor/details/detailsMarkdownTree.ts` | 纯函数：扫描 mdast 同级块，把 `::details … ::` 收成 `details / detailsSummary / detailsContent`；未闭合时原样保留 |
| `editor/details/detailsRemark.ts` | 导出 unified 插件函数，由 `configureSharedDetails` 在 config 阶段注册 |
| `editor/details/detailsSchema.ts` | 三个 ProseMirror 节点：容器、`inline*` 标题、`block+` 正文 |
| `editor/details/detailsStringify.ts` | remark-stringify 的自定义 handler，把 `details` 节点写回围栏 |
| `editor/details/detailsView.ts` | NodeView：左侧 toggle 按钮 + `contentDOM`；点击派发 `setNodeMarkup`，`update()` 同步 `data-open` |
| `editor/details/detailsCommand.ts` | `::details ` 空格触发的 input rule + 工具栏命令 |
| `editor/details/insertDetailsBlock.ts` | 工具栏插入的落点规则（纯函数）：空段落就地替换，否则插在当前顶层块之后 |
| `editor/details/handleDetailsKeyDown.ts` | 键盘判定（纯逻辑）：标题行 Enter/↓ 进正文、↑ 在块上方补段，正文末尾 ↓ 跳出并补段 |
| `editor/details/detailsKeymap.ts` | 把上面的判定挂成 ProseMirror `handleKeyDown` |
| `editor/milkdownShared.ts` | `configureSharedDetails(ctx)` 注册 handler，两个入口共用 |
| `MilkdownContent.module.css` | `.milkdown-details*` 样式（前台阅读器与后台编辑器共用） |

装配位置：`MilkdownWrapper.tsx`（编辑态，含 input rule）与 `MilkdownViewer.tsx`（只读，不含 input rule）。

### 6.3 五条约束（改之前先看）

- **折叠状态存在节点属性上，不存视图闭包**：`details` 节点的 `attrs.open` 是唯一真相，点击走 `setNodeMarkup`，`update()` 把它同步成容器的 `data-open`，CSS 用 `[data-open='false']` 收起正文。状态放视图闭包里会在 NodeView 重建时丢（重建后 `open` 回到 `true`，点了等于没点）。`open` 不参与序列化，Markdown 不变。
- **收起前先移光标**：正文是 `display: none`，选区留在里面会让 ProseMirror 的选区/光标失效；`detailsView` 收起时先把选区挪回标题（`leaveBody` 包在 try 里，失败也不影响折叠），再派发 `setNodeMarkup`。
- **只绑 `click`**：按钮只接一个 `click`，不要加 `pointerdown`/`mousedown` 兜底；也不要往 ProseMirror 管理的 `contentDOM` 子元素上写 inline 样式（DOMObserver 会判定 DOM 与文档不一致而重渲染，把样式冲掉）。
- **自定义命令必须 `.use()`**：`$command` 返回的插件不注册，`callCommand(key)` 找不到命令，点击表现为「毫无反应且不报错」。折叠块的 `insertDetailsCommand` 就踩过。
- **围栏必须配对**：解析按同级块扫描，`::`（兼容 `:::`）独占一行才算收尾；未闭合的 opener 原样保留成段落，不会静默吞掉后文。
- **注册走 `config` 而不是 `$remark`**：schema 插件在 `SchemaReady` 里把 `remarkPluginsCtx` 合并进 remark 处理器，早晚取决于 timer 订阅顺序；`$remark` 与 schema 同等地等 `InitReady`，订阅更晚，插件会赶不上。`configureSharedDetails` 放在 `.config()` 里（ConfigReady 先于 InitReady 完成），顺序是确定的。

### 6.4 已知边界

- 正文里出现 `::` 独行会被当成收尾行，无法转义成纯文本；放在代码块里不受影响。
- opener 必须是**独立段落**：`::details` 紧贴上一段（中间没有空行）会被 Remark 解析成同一段落，不会生成折叠块；编辑器里的空格触发和序列化输出都自带空行，只有手写/粘贴原文时才会踩到。
- 检索侧已在 `rag/chunking/chunkSection.ts` 的 `buildChunks` 里去掉围栏行、保留标题与正文，避免围栏标记污染 FTS 与向量输入。
- 导出 Markdown 时原样带出 `::` 围栏，GitHub 上不渲染（VitePress / MkDocs 可直接用）。
