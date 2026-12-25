---
name: suhua.site
description: 深空墨底上唯一一处鎏金发光的终端风中文技术博客
colors:
  molten-gold: "#ffbf00"
  molten-gold-dim: "#cc9a00"
  deep-space-ink: "#0a0c10"
  deep-space-ink-soft: "#0e1116"
  deep-space-ink-surface: "#11151c"
  hairline: "#1c222c"
  hairline-strong: "#2a3240"
  terminal-black: "#131720"
  terminal-black-chrome: "#0f131a"
  text-primary: "#cdd6e0"
  text-secondary: "#8b96a5"
  text-muted: "#5b6676"
  on-gold: "#0a0c10"
  violet-signal: "#8b7cf6"
  amber-pending: "#f5c542"
  danger-alert: "#ff6b6b"
  success-confirm: "#3fb950"
typography:
  display:
    fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, Menlo, 'Cascadia Code', Consolas, monospace"
    fontSize: "clamp(40px, 7vw, 76px)"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "-2px"
  headline:
    fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, Menlo, Consolas, monospace"
    fontSize: "22px"
    fontWeight: 600
    letterSpacing: "-0.5px"
  title:
    fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, Menlo, Consolas, monospace"
    fontSize: "21px"
    fontWeight: 600
    letterSpacing: "-0.3px"
  prose:
    fontFamily: "-apple-system, 'PingFang SC', 'HarmonyOS Sans SC', 'Microsoft YaHei', sans-serif"
    fontSize: "16px"
    lineHeight: 1.8
  ui:
    fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, Menlo, Consolas, monospace"
    fontSize: "15px"
    lineHeight: 1.7
  label:
    fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, Menlo, Consolas, monospace"
    fontSize: "12px"
    letterSpacing: "0.06em"
  meta:
    fontFamily: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, Menlo, Consolas, monospace"
    fontSize: "12.5px"
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "12px"
  pill: "999px"
spacing:
  3xs: "4px"
  2xs: "6px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  2xl: "48px"
  3xl: "64px"
components:
  button-primary:
    backgroundColor: "{colors.molten-gold}"
    textColor: "{colors.on-gold}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
    padding: "11px 20px"
  button-primary-hover:
    backgroundColor: "{colors.molten-gold}"
    textColor: "{colors.on-gold}"
    rounded: "{rounded.md}"
    padding: "11px 20px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text-primary}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
    padding: "11px 20px"
  button-ghost-hover:
    backgroundColor: "transparent"
    textColor: "{colors.molten-gold}"
    rounded: "{rounded.md}"
  input-field:
    backgroundColor: "{colors.deep-space-ink}"
    textColor: "{colors.text-primary}"
    typography: "{typography.ui}"
    rounded: "{rounded.md}"
    padding: "10px 14px"
  input-field-focus:
    backgroundColor: "{colors.deep-space-ink}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
  tag-pill:
    backgroundColor: "transparent"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.pill}"
    padding: "2px 9px"
  panel:
    backgroundColor: "{colors.deep-space-ink-soft}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.lg}"
    padding: "16px"
  nav-link:
    backgroundColor: "transparent"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    padding: "4px 10px"
  modal-shell:
    backgroundColor: "{colors.deep-space-ink-soft}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.xl}"
    padding: "20px"
---

# Design System: suhua.site

## Overview

**Creative North Star: "鎏金铸造 · The Molten-Gold Foundry"**

古法鎏金是把液态金浇铸到深色器物表面——**器物本身不发光，发光的是被铸上去的那一层金**。整个界面就是这个工艺的现场：深空墨的底几乎不反射任何光，全站唯一的光源是那一处鎏金，其余一切（文字、线条、面板、状态）都安静地待在暗处，只负责被看清。这不是「暗色主题」，是一个**只有一盏灯的车间**。

第二个性格是**终端**。界面说的是一种机器的语言：顶层是 `~/suhua/blog` 的路径栏与红绿灯，区块标题以 `# ` 开头（后台面板是 `# `，弹窗与输入框是 `$ `），标签写成 `years_coding` 这种小写下划线，光标以 `steps(1)` 硬闪而不是渐变淡入。等宽字体是这里的母语，只在读长文时让位给中文无衬线——读完之后，标题又切回等宽。

密度上偏**紧凑而克制**：界面层字号落在 11–14px 的窄带里，靠 1px 描边与三档底色做分区，而不是靠留白拉开距离；只有正文区慷慨（16px / 行高 1.8 / 800px 栏宽）。动效一律短促（默认 0.15s），位置变化只允许 2px 或 4px 这样的小位移。

**已确认的视觉拒绝**（不要试图「优化」掉它们）：纯黑 `#000` 与纯白 `#fff` 的大面积使用；黄以外的任何发光色；大面积渐变铺色；超过 12px 的圆角；装饰用途的绿色（状态语义绿是受控例外，见 Colors）。

**Key Characteristics:**
- 深空墨 `#0a0c10` 底 + 鎏金 `#ffbf00` 单点发光；同一屏发光元素 ≤ 3（推荐 1）
- 等宽优先的界面语言，正文才切中文无衬线，标题再切回等宽
- 层次靠三档底色与 1px 描边，不靠投影；投影只留给真正的浮层
- 状态色是受控例外：成功绿 / 待审琥珀 / 警示红，仅供状态语义，永不装饰
- 深浅两套主题同等维护：深色是身份，浅色是「暖沙纸质」；终端面在两套主题下都保持深空黑

## Colors

调色板的性格是**一盏灯照一间黑屋**：中性色占版面 95% 以上，颜色占比越小越高级。

### Primary
- **鎏金 Molten Gold** (`#ffbf00`): 全站**唯一**的发光色。用于主按钮填充、链接与列表行的悬停态、区块 `#` 号、光标、扫描线、以及所有「这里是活的」的提示。小字号（< 14px）必须改用 **鎏金暗部 Molten Gold Dim** (`#cc9a00`)——亮金在深底上的小字对比度不够。
- **鎏金暗部 Molten Gold Dim** (`#cc9a00`): 悬停边框、深底上的金色小字、滚动条悬停。它不是「更暗的主题色」，而是同一个色的可读性降档。

### Secondary
- **夜罗兰 Signal Violet** (`#8b7cf6`): 与黄互为补色，**只许出现在三类位置**——① 代码与终端里的关键字；② 命令提示符的第二个符号（`$` 之后的 `❯`）；③ 背景里 ≤ 6% 透明度的次级径向光。任何第四类用法都要先问「这是不是变成了第二种品牌色」。

### Tertiary
- **琥珀待审 Amber Pending** (`#f5c542`): 待审核 / 进行中 / 需要人看一眼的状态。也是顶栏红绿灯的中间那盏灯。
- **警示红 Danger Alert** (`#ff6b6b`): 错误、删除、失败、红绿灯的第一盏灯。日常界面里应当几乎看不见。
- **确认绿 Success Confirm** (`#3fb950`): 成功语义。**这是「全站禁绿」的受控例外**——用户已确认：装饰与品牌层永远禁绿，状态语义层不受此限。它只用于状态图标、状态徽标、终端面状态点。
- **终端黑 Terminal Black** (`#131720`) / **Terminal Black Chrome** (`#0f131a`): 代码块主体与它的头栏。**在深浅两套主题下都保持不变**，因为语法高亮要求一个恒定的深底。

### Neutral
- **深空墨 Deep-Space Ink** (`#0a0c10`): 页面底色与输入框内底。近黑、带一点冷蓝，绝不是纯黑。
- **深空墨·次 Deep-Space Ink Soft** (`#0e1116`): 面板、卡片、终端窗口主体的底，比页面底亮一档。
- **深空墨·浮 Deep-Space Ink Surface** (`#11151c`): 列表悬停、面板头栏、工具栏。三档底色构成本系统**全部的层次语言**。
- **发丝线 Hairline** (`#1c222c`) / **发丝线·强 Hairline Strong** (`#2a3240`): 默认分隔线与需要更清晰时的描边。**1px 描边是这套设计的主要形状语言**，重量比投影重要得多。
- **文字三级 Text Primary / Text Secondary / Text Muted** (`#cdd6e0` / `#8b96a5` / `#5b6676`): 正文（偏蓝白的柔和白，禁纯白大面积铺）/ 描述与导航 / 日期、路径、注释等非关键信息。`--muted` **禁止用于正文**。
- **金上文字 On Gold** (`#0a0c10`): 压在鎏金底上的文字与图标。它是独立 token 而不是「引用底色」，因为它**在两套主题下都必须保持深色**。

浅色主题是**暖沙纸质**方案，只在色板层重映射（`globals.css` 的 `:root` 与 `[data-theme='light']` 两个块）：底 `#f4f1ea`、次底 `#efece4`、浮层 `#e7e3d8`、线 `#d6d1c2` / `#b9b3a0`、文字 `#1d1d1d` / `#55524a` / `#8b867a`、鎏金降为 `#c99200`（暗部 `#a87c00`）、罗兰降为 `#6a5acd`、状态色整体加深（`#1a7f37` / `#b8860b` / `#c0392b`）。**`--code-block-*` 系列不参与重映射。**

### Named Rules
**The Single Light Source Rule.** 发光只能来自鎏金，且同一屏同时发光的元素 ≤ 3（推荐 1）。紫罗兰、琥珀、警示红**永远不许有 glow**——想要强调，改字号或描边，不要加第二盏灯。

**The Gold-Is-Always-Light Rule.** 鎏金在深浅两套主题下都是**亮底**，所以压在它上面的字永远是 `--on-accent`（`#0a0c10`）。**绝不许**把金色按钮的文字色写成会随主题重映射的语义色（如 `var(--bg)`）——曾经这么写过，浅色模式下金色按钮的字只有 2.45:1。

**The Status-Exception Rule.** 「全站禁绿」只约束装饰与品牌层。状态语义（成功绿 `#3fb950` / 待审琥珀 `#f5c542` / 警示红 `#ff6b6b`）是受控例外，且**只出现在状态位上**，不能铺成面。

**The Terminal-Fixed Rule.** 终端面（代码块、Agent 工具轨迹行）在两套主题下都保持深空黑底，其状态色用 `--code-block-success/warning/danger` 而不是语义层的三个状态色——后者在浅色主题下会变暗，压到 `#131720` 上只有 3.3–3.5:1，读不清。

**The Contrast Floor.** 正文与底色 ≥ 12:1（当前 `#cdd6e0` on `#0a0c10` ≈ 13:1）；终端面状态色 ≥ 6:1；金底上的字 ≥ 4.5:1。

## Typography

**Display Font:** JetBrains Mono 栈（`--mono`：JetBrains Mono → Fira Code → SF Mono → ui-monospace → Menlo → Cascadia Code → Consolas）
**Body Font:** 系统无衬线栈（`--sans`：-apple-system → PingFang SC → HarmonyOS Sans SC → Microsoft YaHei）
**Label/Mono Font:** 与 Display 同一套 `--mono`

**Character:** 等宽是这套设计的母语——界面、导航、按钮、标签、表格、面板头栏全部等宽，于是整站读起来像一台机器的输出。只有**长文正文**让位给 `--sans`（中文无衬线在长段落里明显更好读），而正文里的 `h1`/`h2`/`h3` 又切回等宽——层次因此不是「大小之分」，而是「机器说话 vs 人说话」的切换。

### Hierarchy
- **Display** (700, `clamp(40px, 7vw, 76px)`, 行高 1.05, 字距 -2px): 首页 Hero 的 `whoami` 标题。整站只有这一处用到这个量级；标题尾部跟一个闪烁方块光标（`0 0 14px` 金色辉光，1s `steps(1)` 硬闪）。
- **Headline** (600, 22px, 字距 -0.5px): 区块标题（首页各段、后台视图标题）。**必须与 `# ` 前缀同现**——`#` 用鎏金 26px 加 `text-shadow: 0 0 18px` 辉光，标题行右侧跟一条 `linear-gradient(90deg, var(--line-strong), transparent)` 的收尾细线。
- **Title** (600, 21px, 字距 -0.3px): 文章详情的 `h1`/`h2`（等宽，段距 16px 0 16px）；`h3` 降到 16.5px。
- **Prose** (400, 16px, 行高 1.8, `--sans`): 文章正文。阅读栏宽 **800px**，段落间距 18px。这是全站唯一允许慷慨留白的地方。
- **UI** (400, 15px, 行高 1.7, `--mono`): `body` 默认值——所有界面文字的基线。
- **Label** (12px, 字距 0.06em, `--mono`, `--muted`): 表单标签、统计条标签、面板右侧说明。
- **Meta** (12.5px, `--mono`, `--muted`): 日期、路径、阅读时长、`~/suhua/blog`。

### Named Rules
**The Mono/Sans Division Rule.** 界面一律 `--mono`；只有长文正文切 `--sans`；正文内的标题切回 `--mono`。任何在界面层引入无衬线的改动都是错的——除了 Toast（它算是「系统通知」，已用 `--sans` 13px）。

**The Lowercase Machine Label Rule.** 所有由系统产出的标签一律**小写 + 下划线**（`years_coding`、`posts_written`、`cups_of_coffee`），**永不大写化**、也不写成中文。中文说明放在它旁边或下面，不要替换它。

**The 11–14 Band Rule.** 界面层字号只允许落在 11 / 11.5 / 12 / 12.5 / 13 / 13.5 / 14px 这七档里（既有的 10.5 / 15 / 15.5 / 16 / 16.5 / 18 / 21 / 22 / 26 只属于正文、标题与统计数字）。新增字号先问能不能用现有档位。

## Layout

**容器**：`.wrap` —— 宽 100%、`max-width: 1200px`、居中、左右内边距 24px。整站所有内容都走它，唯一允许满宽的是背景装饰层（`.bg-grid` 双径向光 + 26px 点阵、扫描线）。

**节奏**：区块 `padding: 64px 0`；首页 Hero `96px 0 72px`；文章详情头 `26px 0 10px`（正文区上留白 0）。区块之间不靠留白拉开，靠**底色与描边**分区。

**阅读页**：`.articleBody` 是 flex 两栏——正文可伸缩 + 右侧 220px 目录栏（收起后 56px），栏间 48px；正文栏底部内容限制 800px。目录栏宽度用 `0.3s cubic-bezier(.4,0,.2,1)` 过渡，这是全站少数几个 0.3s 级别的动效之一。

**后台**：左侧侧栏默认 200px，右边界可左右拖动（160–420px，且始终给主区留 360px）、边界 150px 处的箭头可整栏收起（收起后只剩那条边界），宽度与收起状态记在 `localStorage('suhua.admin.sidebar')`；≤ 800px 收成 56px 图标栏，此时拖动与收起都关掉；主区 24px 内边距；仪表盘是 `1.6fr / 1fr` 双栏（≤ 1000px 塌成单栏）；统计卡网格 `repeat(auto-fit, minmax(200px, 1fr))`、间距 14px。

**断点**：现存断点是逐组件拍的散值——640 / 768 / 800 / 860 / 900 / 1000 / 1200。真正承重的是两个：**640**（顶栏隐藏时钟与路径、导航收窄）与 **800**（后台侧栏收成图标栏）；1000 与 1200 各用于一处双栏塌陷与导航收窄。新组件优先复用这四个，不要继续制造一次性断点。

### Named Rules
**The Wrap-Not-Full-Bleed Rule.** 内容永远走 `.wrap`（1200px 居中）；满宽只属于背景装饰层。需要「更宽」时先问是不是该改区块结构，而不是破例拉宽。

**The Two-Breakpoint Rule.** 新组件默认只考虑 640 与 800 两个断点；1000 / 1200 只有在真的出现双栏时才用。

## Elevation & Depth

**色调分层，不是投影。** 深度由三档底色表达：页面 `--bg` → 面板/卡片 `--bg-soft` → 悬停/头栏 `--surface`；再叠上 1px 描边（默认 `--line`，强调时 `--line-strong`）。面板在静止时**完全没有投影**，悬停只做两件事：描边提到 `--line-strong`，整块上浮 2px。

金色辉光承担的是**状态**而不是高度：按钮常态 `0 0 24px var(--accent-25)`，悬停升到 `0 0 36px var(--accent-45)`；输入聚焦用**描边式聚焦环** `0 0 0 1px var(--accent-15)`（外扩 1px，不是发光斑）；标题的 `#` 与光标用 `text-shadow` 或小半径辉光。

真正的投影只出现在**浮层**（弹窗、抽屉、下拉）上，且必须**同时带 1px 描边**：`0 24px 60px rgba(0,0,0,.6)` 压底 + `0 0 40px rgba(255,191,0,.12)` 的一层金色微光 + `1px solid var(--line-strong)`。遮罩 `rgba(5,6,10,.72)` + `backdrop-filter: blur(4px)`。

毛玻璃用在三处，强度递增：顶栏 `--bg-82` + `blur(12px)`（52px 高、`position: sticky`、下边框 1px）；Toast `surface 88%` + `blur(16px)`；弹窗遮罩 `blur(4px)`。

### Shadow Vocabulary
- **状态辉光·常态** (`box-shadow: 0 0 24px var(--accent-25)`): 主按钮静止时。
- **状态辉光·悬停** (`box-shadow: 0 0 36px var(--accent-45)`): 主按钮悬停；按层级可降档到 16–28px。
- **聚焦环** (`box-shadow: 0 0 0 1px var(--accent-15)`): 输入框 `:focus`，与 `border-color: var(--accent-dim)` 同时出现。
- **浮层投影** (`box-shadow: 0 24px 60px rgba(0,0,0,.6), 0 0 40px rgba(255,191,0,.12)`): 弹窗/抽屉/下拉，必须配 1px 描边。
- **自动填充重置** (`box-shadow: 0 0 0 1000px var(--bg) inset`): `input:-webkit-autofill` 专用，防止浏览器把输入框刷白。

### Named Rules
**The Glow-Is-State Rule.** 辉光永远表示状态（悬停/聚焦/当前项/光标），**不表示高度**。想要「更浮起来」就换底色档位或投影，不要加大辉光。

**The Two-Layer Depth Rule.** 浮层要么「深色投影 + 1px 描边」同时出现，要么两者都不用。只有投影没有描边 = 边缘发虚；只有描边没有投影 = 和面板分不开。

**The Flat-Panel Rule.** 面板、卡片、表格静止时零投影。全站唯一的例外是浮层。

## Shapes

形状语言是**发丝线与小圆角**：1px 描边画出所有边界，圆角收在 6–12px 的窄带里（观察到的实际使用：4px 微件、6px 密集控件与内层、8px 按钮与输入框、10px 列表行与面板、12px 终端窗口与弹窗）。圆角超过 12px 的只有历史遗留的 14 / 16 / 22px 三处，不要扩散。

**胶囊**（999px）只给三样东西：标签 pill、顶栏红绿灯、Toast。**正圆**（50%）只给红绿灯的灯珠与头像。**切角**只出现一次：提问气泡右上角切一刀（`12px 2px 12px 12px`），这是「问一问」的签名形状。

边框策略：默认 `--line`；需要分清层级时 `--line-strong`；悬停时边框**变金**（`--accent` 或 `--accent-dim`）是这套设计最重要的一个交互信号——它代替了大部分场景里的背景变化。禁止硬边光晕（发光一律 blur 型）。

### Named Rules
**The 6–12 Rule.** 圆角落在 6–12px；4px 只给内嵌微件；胶囊只给标签/红绿灯/Toast。超过 12px 需要一次明确的决定。

**The Hairline-First Rule.** 先考虑 1px 描边，再考虑投影。这套设计里 90% 的分区是线做出来的，不是影。

## Components

### Buttons
克制、有一点点重量：静止时安静，悬停时**抬起来 2px**。

- **Shape:** 8px 圆角（`--rounded.md`），1px 描边，内边距 `11px 20px`，等宽 14px，`transition: all .18s ease`。
- **Primary:** 鎏金填充 + `--on-accent` 文字、字重 600、描边同色，常态辉光 `0 0 24px var(--accent-25)`。
- **Hover / Focus:** 所有变体 `transform: translateY(-2px)`；主按钮辉光升到 `0 0 36px var(--accent-45)`；幽灵按钮边框与文字转鎏金；危险按钮边框与文字转警示红。焦点态沿用浏览器的 `:focus-visible`，不额外画环。
- **Ghost:** 透明底 + `--line-strong` 描边 + `--text` 文字——后台工具栏的默认按钮。
- **Danger:** 幽灵按钮的红色版（文字 `--text-dim` → 悬停 `--danger`），不要做成红色填充块（红色填充只留给弹窗里的最终确认）。

### Chips (标签 pill)
- **Style:** 11px 等宽、内边距 `2px 9px`、胶囊圆角、`--line-strong` 描边 + `--text-secondary` 文字，透明底。
- **State:** 悬停文字转鎏金、边框转 `--accent-dim`。语义变体各自换色而不换形状——金色版（`--accent` 文字 + `--accent-40` 描边 + `--accent-07` 底）、待审版（琥珀家族，`--amber-40` / `--amber-07`）、危险版（`--danger` + `--danger-40`）。

### Cards / Containers
- **Corner Style:** 面板与统计卡 10px；终端窗口 12px。
- **Background:** 面板 `--bg-soft`；头栏 `--surface`；终端窗口主体 `--bg-soft`。
- **Shadow Strategy:** 静止零投影（见 Elevation & Depth）。
- **Border:** `1px solid var(--line)`；悬停提到 `--line-strong`。
- **Internal Padding:** 14–20px（头栏 `11px 16px`、面板体 16px、终端体 `20px 22px`）。
- **Panel Header Signature:** 头栏左侧是鎏金 `# ` 前缀 + 13px 标题，右侧 `margin-left: auto` 放 12px `--muted` 说明。列表行悬停整行换 `--surface` 底 + 右移 4px + 标题转金 + 尾部 `→` 淡入。

### Inputs / Fields
- **Style:** 底 `--bg`（比面板更暗，形成内凹）、`1px solid var(--line)`、8px 圆角、等宽 14px、内边距 `10px 14px`；placeholder 用 `--muted`。
- **Focus:** `border-color: var(--accent-dim)` + 描边式聚焦环 `0 0 0 1px var(--accent-15)`；不要用外发光。
- **Label:** 12px `--muted`，字距 0.06em，与字段间距 6px；标签行右侧可挂 12px 的次要操作。
- **Autofill:** 必须用 `-webkit-text-fill-color` + `0 0 0 1000px var(--bg) inset` 覆写，否则 Chrome/Safari 会把输入框刷成白底（浅色主题下尤其致命）。

### Navigation
- **Topbar:** sticky、52px 高、`--bg-82` + `blur(12px)`、下边框 1px `--line`。左侧红绿灯（警示红 / 琥珀 / **鎏金**——第三盏灯就是主题色）+ 品牌 mark + 路径 `~/suhua/blog`（`--muted` 13px，当前段用鎏金）；导航 `margin-left: auto`，13px `--text-dim`、内边距 `4px 10px`、6px 圆角。
- **States:** 悬停 = 文字转鎏金 + `--accent-08` 底色；当前项同样用金色。
- **Mobile (≤ 640px):** 隐藏时钟与路径，导航间距归零——**不做汉堡菜单**，导航项本身很少。

### Toast (系统通知)
顶部居中、胶囊（9999px）、`surface 88%` + `blur(16px)`、1px `--line-strong` 描边 + 双层投影；内容用 13px `--sans`（全站唯一在界面层使用无衬线的组件）；成功/错误/信息三种图标分别用确认绿 / 警示红 / 夜罗兰。入场 `0.28s cubic-bezier(0.16,1,0.3,1)` 从 -20px 滑下并轻微放大，退场 `opacity 0.2s` + 上移 12px 缩小 0.96。

### Terminal Block (签名组件)
伪终端窗口：12px 圆角、`--bg-soft` 底、1px `--line` 描边、头栏 `--surface` + 红绿灯 + 12px `--muted` 标题。正文等宽 14px、行距 `margin-bottom: 4px`；片段颜色是固定语法：注释 = `--muted`、关键字 = 夜罗兰、命令 = `--text`、字符串/高亮 = 鎏金。**数据里不写空格**，相邻片段的 1ch 间距与 `indent`（ch 单位）、`commentCol` 全部由渲染层决定。行尾可选闪烁光标：`0.55em × 1.05em` 鎏金块 + `0 0 10px var(--accent-60)`，1s `steps(1)`。

### Agent Tool-Trace Row (签名组件)
「问一问」里工具的每一行轨迹走**代码块家族**：满宽 1px 描边（`--code-block-border`）、6px 圆角、深空黑底、等宽 12–13px，行尾一个状态点（成功/进行中/失败用 `--code-block-*`）。**不许改成「左竖线 + 淡底」**——那是 markdown 引用的语法（金色竖线 + 鎏金微透底），两者挨着就分不出来；**也不许用夜罗兰**（它只有三类用途）。

### Inline Link (正文链接)
正文内的 `a` 靠**颜色 + 下划线**双重区分：深色主题字色 `--accent`、浅色主题 `--accent-dim`（与行内代码同一套映射），下划线为同色 40% 透明、`1px`、`offset 3px`。悬停下划线转实色并加 `--accent-08` 底。落点只在 `MilkdownContent.module.css`（编辑器与阅读器共用）。

### Motion
状态过渡默认 **0.15s**（颜色、边框、阴影），可交互容器 **0.18s**（含 `translateY(-2px)`）；宽度/位置类 **0.3s cubic-bezier(.4,0,.2,1)**；入场用 `0.55s ease` 的透明度 + `translateY(16px)`（滚动显现，`IntersectionObserver` 阈值 0.1）；扫描线 7s linear 且**只有首页**。已有一处 `prefers-reduced-motion` 处理——新增动效必须跟。

### Named Rules
**The 150ms Rule.** 状态变化（颜色/描边/辉光）默认 0.15s；只有位移与宽度用 0.3s 的 `cubic-bezier(.4,0,.2,1)`。超过 0.3s 的过渡需要理由。

**The Lift-2px Rule.** 可点击元素悬停 = `translateY(-2px)`；列表行横移 = `translateX(4px)` + 尾部 `→` 淡入。不要发明第三套反馈。

**The `$ ` / `# ` Prefix Rule.** 面板与区块标题用 `# `，弹窗与命令式输入用 `$ `，两者都是鎏金等宽且写在 CSS 的 `::before` 里——**不要写成 DOM 文本**，否则复制与无障碍读屏都会带上它。

## Do's and Don'ts

### Do:
- **Do** 只引用语义 token（`var(--accent)`、`var(--bg-soft)`），永不写 hex / `rgb()` / `hsl()`；新增或抽离的 CSS 模块必须 100% 零色值（门禁在 `pnpm lint` 里：`scripts/check-css-tokens.mjs`，秒级反馈）。
- **Do** 用 `color-mix(in srgb, var(--accent) 7%, transparent)` 或已有的 `--accent-07 / -15 / -25 / -40 / -45` 系列做透明色，**禁止手写 rgba**。
- **Do** 小字号（< 14px）的金字用 `--accent-dim`；`--muted` 只用于非关键信息。
- **Do** 让发光只来自鎏金，且同一屏 ≤ 3 处；辉光只表达状态。
- **Do** 浮层同时给「深色投影 + 1px `--line-strong` 描边 + blur 遮罩」。
- **Do** 写 `::selection` 时底色与字色**成对写进通用规则**（`::selection { background: var(--accent); color: var(--on-accent) }`）—— 新页面 / 新容器自动生效，**不要再按页面或容器登记字色**；代码区（`.milkdown-code-block` / `pre`）保留 35% 鎏金半透底并用 `color: currentColor` 让 token 回到自身颜色，另给 `.cm-content` / `pre > code` 终端浅字兜底 —— 删掉 `currentColor` 会把 token 染成单色（2026-09 事故），完整判据见 `docs/topics/踩坑记录/06-样式与主题.md`。
- **Do** 新增动效时补 `prefers-reduced-motion` 分支。
- **Do** 深浅两套主题一起验：每个新颜色都要在 `:root` 与 `[data-theme='light']` 两个块里有落点（`--code-block-*` 除外）。

### Don't:
- **Don't** 用装饰性的绿色，也不要把状态绿铺成面；绿色只出现在状态位（图标、徽标、状态点）。
- **Don't** 大面积使用纯黑 `#000` 或纯白 `#fff`（仅按钮填充、文字底色这类局部允许）。
- **Don't** 引入第二种发光色——夜罗兰、琥珀、警示红**都不许有 glow**。
- **Don't** 大面积渐变；`linear-gradient` 只允许出现在极细的分隔线、扫描线与标题收尾线上。
- **Don't** 让圆角超过 12px；胶囊只给标签 / 红绿灯 / Toast，正圆只给灯珠与头像。
- **Don't** 在深色终端面上直接复用语义状态色（`--success` / `--amber` / `--danger`）——浅色主题下它们会变暗到 3.3–3.5:1；用 `--code-block-*`。
- **Don't** 把 `# ` / `$ ` 前缀写成 DOM 文本，也不要把金色按钮的文字色写成会随主题重映射的变量。
- **Don't** 给静止的面板/卡片加投影，也不要用「左竖线 + 淡底」表示工具轨迹（那是 markdown 引用语法）。
- **Don't** 为了「更现代」把界面字体换成无衬线，或把界面字号抬出 11–14px 窄带。
- **Don't** 继续制造一次性断点；复用 640 / 800，必要时 1000 / 1200。
