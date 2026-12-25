<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:suhua-nextjs-rules-zh -->

> **上方英文块**（`next dev` 自动生成，删了会被还原）：本版 Next.js 有破坏性变更，**写代码前先读 `node_modules/next/dist/docs/` 的随包指南**。

<!-- END:suhua-nextjs-rules-zh -->

<!-- BEGIN:suhua-project-guide -->

# 项目指引（suhua.site）

> 说明：Claude Code 的 `CLAUDE.md` 仅通过 `@AGENTS.md` 引用本文件。**后续所有项目说明（命令、架构、规范、踩坑）一律直接写到本文件**，不要改 `CLAUDE.md`。

## 这个项目是什么

- 个人博客站 **suhua.site**：Next.js `16.3.3` + React `19.2.8` + Prisma + SQLite（版本以 `package.json` 为准）。
- 正文由 Milkdown 渲染；「问一问」划词问答现存**免费路径**一条（自绑 Key 那条 2026-10-11 已整体删除，不是「冻结」）。免费路径**自 2026-10-15 起对所有登录用户开放**（原先那道「只放给管理员」的闸已随 P0-25 删除）；开放前置是注册链路上的三道限流（`src/lib/authLimits/`，见 `docs/topics/用户管理方案.md` §9 第 6 条与 `docs-v2/用户与权限/总览.md`）。`src/data/*` 目前全是 P1 占位，不是真实内容。

> 本文件只放**每次会话都要用得到的判断依据**：这一段与下面两节是**事实**，`# 项目编码规范` 与 `## 工作纪律` 是**做法**，`## 技术高压线` 与末尾索引是**不知道就会做错**的约束。要展开到第三句的细节，一律写进 `docs/topics/`，这里只留一行指针。

## 答案在哪（按场景跳，别全量读）

| 要做什么 | 先读 |
|---|---|
| 写功能 / 接口 / 数据模型 | `docs/design/02-技术方案.md` |
| 改页面与交互 | `docs/design/01-UI设计方案.md`（原型在 `docs/design/prototypes/`） |
| 写表单里的数字输入 | **直接用 `src/components/ui/NumberInput.tsx`** —— 千分位显示、自绘上下箭头（主题 token）、`allowDecimal` 开关、空值回传 `NaN`；**别再手写 `type="number"`**（它与千分位不兼容） |
| 写表单里的下拉 | **直接用 `src/components/ui/Select.tsx`**（单选；弹层自绘 + 键盘支持）—— **别用原生 `<select>`**：它的弹层由浏览器画，定位、配色、选中态都不受我们控。多选/搜索/新建标签用 `ui/MultiSelect.tsx` |
| 碰颜色 / 字体 / 间距 / 圆角 / 动效 | **`DESIGN.md` —— 视觉与 token 的唯一权威**；定调理由见 `docs/design/00-配色方案说明.md` |
| 写文案 / 判断该不该有这个功能 | `PRODUCT.md`（产品事实与证据边界） |
| 想快速了解项目现状 | `docs/topics/项目架构与现状.md`（全景快照） |
| 做划词问答（UI 现状 / Agent 演进） | `docs/topics/划词问答UI交互设计/`、`docs/topics/划词问答agent/`（各从自己的 `index.md` 进，**严禁全量读入**） |
| 改站内检索 / 做 RAG / 调查询相关度 | `docs/topics/划词问答agent/12-站内检索RAG方案.md`（设计；1.1~2.4 已实现）+ `13-站内检索RAG实施方案.md`（施工/运维；1.1~3.3 已完成，干净环境待演练） |
| 用图标 | `docs/topics/图标统一方案.md`（统一 `lucide-react`） |
| 要部署 / 排查线上环境 | `docs/topics/部署与运维/index.md`（形态、并发热线、扩容顺序与欠账；**WAL 已实施（2026-10-13），其余方案尚未实施**） |
| 找不着北 | `docs/index.md`（完整索引，四层渐进式阅读） |

> ⚠️ 动手改任何区域前，先扫一眼 [`docs/topics/踩坑记录/`](docs/topics/踩坑记录/index.md) 的路由表 —— 30 秒，比事后排查便宜得多。

## 命令

包管理器 **pnpm**。**没有测试框架**，也没有 `pnpm test` —— 日常验证只有 `pnpm lint` + `pnpm exec tsc --noEmit`（`tsx` 还用于 `prisma/seed.ts` 与 `scripts/rag.ts` / `scripts/model-keys.ts` 等运维脚本）。

```bash
pnpm dev                            # 开发服务器 localhost:3000
pnpm lint                           # ESLint（含 CSS 色值门禁、客户端边界门禁）
pnpm exec tsc --noEmit              # 类型检查

pnpm prisma db seed                 # 把 src/data/* 写入 SQLite（幂等 upsert；不建 RAG，seed 后跑 rag.ts reindex --all）
pnpm exec tsx scripts/rag.ts stats  # RAG 索引状态：块 / FTS / 向量 / 缺口
pnpm prisma migrate dev --name X    # 创建并应用迁移
pnpm prisma generate                # 重新生成客户端到 src/generated/prisma
pnpm model-keys:rotate               # 一键轮换免费模型池主密钥；其余子命令走 pnpm exec tsx scripts/model-keys.ts <check|prepare|reseal|finish>
```

`pnpm build` / `pnpm start` / `pnpm smoke`（全量打包 + 全量冒烟）**只在你明确要求时跑**。Prisma 客户端不必手动生成：`postinstall` 已配 `prisma generate`，本地 clone 与部署机都自动；生成物 `src/generated/prisma` 被 `.gitignore` 忽略。

- Prisma / SQLite 的高压线见本文末尾 [`技术高压线`](#技术高压线动手前必看) —— 那里是它们唯一的常驻地。

<!-- END:suhua-project-guide -->

<!-- BEGIN:suhua-project-conventions -->

# 项目编码规范（suhua.site）

## 命名

- **不写缩写**：标识符（变量 / 属性 / 类型 / CSS Module 类名）一律完整单词（`icon` 不是 `ic`，`segment` 不是 `seg`），复合词 camelCase 全拼（`sideFooter`、`placeholderIcon`）。例外只有下表这几个约定俗成的缩写。
- **判据**：凡**我们自己起的**名字一律写全 —— `runSettlementTransaction` 不写成 `runSettlementTx`；只有照抄生态 / 库的既有写法才保留缩写。

| 例外 | 为什么不动它 |
|---|---|
| `cn`(classnames) / `id` / `url` / `src` | 业界通用 |
| `ctx`(context) | Koa / Milkdown / 本项目 `HandleSendContext` 都这么写，展开反而与框架 API 对不上号 |
| `tx`(transaction) | Prisma `$transaction(async (tx) => …)` 的官方参数名，不自行改成 `transactionClient` |
| `num`(Number) | 约定俗成（`editorKeyNum`）；**只限 `num`** —— `nb` / `n` / `no` 仍禁止，计数用 `count`、总数用 `total` |

- 组件 TSX 与对应 `Xxx.module.css` 的类名保持语义一致（`styles.icon` ↔ `.icon`）。
- **借来的行业术语先核对含义**：把「名字承诺」与「代码实际判断」并排写，对不上就改名 —— 不要因为「业界都这么叫」就留着。（`cjk` → `nonAscii` 那一课见 [`踩坑记录/08`](docs/topics/踩坑记录/08-命名与术语.md)）
- **文件名 = 主要导出**：单导出文件取导出名去掉 `create` / `run` / `resolve` 这类动词前缀后的核心名词（`modelStep.ts` ↔ `runModelStep`）；出现第二个名字就是错的。例外：主题 / 协议名（`steps.ts`、`sse.ts`）与框架约定名（`page.tsx` / `route.ts` / `*.module.css`）。

## 沟通

- **禁止单字母 / 一词代称**（`E`、`H`、`N`、`k`、`T`…）出现在回复、方案、文档、注释、提交信息里：代称会随上下文漂移，读者得回翻好几段才知道它指什么。写完整名称（「章节摘录最大字符数」）或直接写标识符（`sectionExcerptMaxChars`）。
- 例外只有三类：① 一次性数学推导中，紧邻上一行刚给过完整定义；② 循环下标；③ `$` / `μ` 这类公认符号 —— **且都不许跨段落 / 跨小节沿用**。
- **「agent 循环」默认指免费路径**：回复 / 方案 / 文档 / 注释里写「agent 循环」而**不标路径**时，一律指**免费路径**那条（服务端执行；循环内核 `src/agent/loop/`，驱动与接线在 `src/agent/stream/`、`src/agent/driver/`、`src/agent/quota/`、`src/agent/turns/`）。要指**自费路径**（浏览器执行的那条，**2026-10-11 已整体删除**，原 `src/lib/agent/ownKey/**`）**必须显式写「自费路径」** —— 否则读者分不清「正在建的那条」与「已经删掉的那条」（`01` / `02` / `03` 等文档里的「agent 循环」讲的是后者）。

## 注释

行数与计数口径以用户级 `~/.omp/agent/AGENTS.md` §代码注释 为准（`/**` 声明块 ≤3 行，`//` 行内块 ≤1 行，只数内容行，`@param` 等不计入），本仓不重复。以下只留本仓特有的事：

- **先定义，再解释**：常量 / 类型 / 字段 / 方法的第一句先回答「它是什么 / 做什么」；「为什么这么设计 / 改了会怎样」放第二句，不要用设计理由代替定义。
- **方法与它返回的每个属性各写一行**：方法头只说明它**做什么**（一句话），返回结构里的每个字段 / 属性各写清作用（例：`createLoopAccounting` 的方法与 `LoopAccountingTotals` 的字段）；「为什么这么写 / 反直觉的约束 / 踩过的坑」写在那件事发生的那一处（行内或字段旁），不堆进方法头。
- 事故经过 / 判定实验 / 设计推演 / 迁移步骤 → 写进 `docs/topics/`，注释里只留一行结论 + 指针。
- 执行：`local/comment-line-limit` **只卡新增**，两档上限（声明块 3 / 行内块 1）配在 `eslint.config.mjs`；**存量超限不专项清理，遇到时就顺手压到限内**，并把 `scripts/comment-lines-baseline.json` 里该文件的数字调小；压到 0 删掉该行，全部清零后删掉基线文件。

## 编写代码

- **必须符合 SOLID，但抽象不是越多越好**：没有第二个消费者、没有替换边界时，不抽接口；无消费者的抽象按缺陷处理。
- **可 review 优先**：一个文件一个概念；纯逻辑与 IO 分离；依赖和失败态显式；不引入第二套写法。
- **不预埋未来里程碑**：当前验收不需要的字段、参数、接口、空实现，不加。
- **行为保持的重构与行为变更分开提交**；一个提交只做一件事。
- **范围外问题只记录**，不在当前里程碑顺手修。

## 里程碑

- 里程碑是交付与评审边界，不是架构边界；不为里程碑建目录、接口或适配层。
- 开工前先列 5–10 条可观察的验收 checklist，再写代码。
- 先写最小实现让 checklist 通过；通过即停。
- 完工后逐条给出证据；没有证据的项不得声称完成。

## Review guide

非平凡改动交付时附 1–2 页 review guide：

- 改了什么
- 文件地图与风险等级
- checklist 结果与证据
- 最值得看的 diff 片段（文件:行）
- 已知偏差与未覆盖边界
- 手工验证步骤

<!-- END:suhua-project-conventions -->

## 工作纪律（每次会话都适用）

- **诚实**：不要编造术语或伪概念掩盖失误，要说「不知道」「没查证」。
- **机制名**：不要写「文档承诺了、代码里没有」的机制名 —— 把两者并排写、对不上就是幻觉；指不到「文件 + 符号」时只许写「未实现 / 不存在 / 待做」。复制旧段落要逐句重核（`context.ts`、`rehype-sanitize` 都这么被写错过）。
- **验证**：不要跑 `pnpm build` / `pnpm smoke`，要只用 `pnpm lint` + `pnpm exec tsc --noEmit` —— 除非我当次明确要求「发版验证 / 冒烟」。
- **读文件**：不要把同一个文件拆成 5~6 段反复读、也不要连续 `grep` / `read` 刷屏，要读一次就掌握上下文。
- **改文件**：`write` 被拒时不要用 bash / python 覆盖绕开，要重读再改；整篇 `write` 只用于新建文件、或本次会话自己完整写过的文件。确需覆盖别人重构过的文件 → 见 [`踩坑记录/05`](docs/topics/踩坑记录/05-工作流程.md)。
- **改名**：不要只改定义处，要 grep 旧名核到源码 / 注释 / `docs/` 零命中（`rename_file` 实测漏过 import）。
- **子 Agent**：不要随手起 Explore / Plan，要在对话里给思路、确认后一次执行。
- **被打断**：不要静默重试残留任务，要立刻清空待办队列、先用纯文本正面回答，等新方向再重开干净链路。
- **被反问**：不要一边回答一边在后台偷跑重量级任务，要先正面回答。
- **浏览器 / 视觉验证**：不要擅自打开任何浏览器做视觉验证 —— 受管实例、`file://` 本地静态页、截图一律算「开浏览器」，relay 更是**你的真实 Chrome**（会接管可见标签）。要开必须先说清「地址 / 动作 / 会碰的标签」并等我点头，不要先开再问。简单 UI 改动（内边距 / 颜色 / 圆角 / 文案 / 图标大小）不要自己核对，留给我看（我当次明确要求除外）。行为类改动（交互流程、键盘、弹层定位、选区）要自己验，但**只许用非浏览器手段**（读源码、`pnpm lint`、`pnpm exec tsc --noEmit`、脚本模拟）；判据不足就写「无法自查 + 依据」，不要拿浏览器补。选择器命中与层叠优先级要读源码，不要用浏览器试。
- **提交**：不要自作主张 `git commit` / `push` / `add`，要停在「工作区已改好、可看 diff」；只有我当次说「提交」才算授权，且**只那一次**（`git status` / `diff` / `log` 随便跑）。
- **格式化**：不要跑 `prettier --write` / `eslint --fix`（`.prettierrc` 存在 ≠ 仓库归 prettier 管），要交给我的 IDE；整仓 prettier 化是单独一笔提交。
- **看到我没改过的行**：不要「跟 `HEAD` 对齐」改回去，要先问一句（判据：用 `pnpm exec prettier <file>` 的输出对比，别凭 git 旧版本推断）。

## 技术高压线（动手前必看）

**Prisma / SQLite**
- 不要 `from '@prisma/client'`，要从 `@/generated/prisma/client`（客户端生成在 `src/generated/prisma`）；不要自己 new，要从 `src/lib/prisma.ts` 取单例（防 dev 热重载多实例）。配置在 `prisma.config.ts`（`engine: "classic"`）。
- 改完 schema 不要指望热重载，要重起进程 —— 否则报 `undefined (reading 'count')` / `prisma.xxx is undefined`，**极易误判成代码 bug**；重起前先 grep `src/generated/prisma` 的 `modelProps` 确认已生成。
- `DATABASE_URL` 不要写相对路径，要写绝对路径（`file:/…/prisma/dev.db`）—— 相对路径在 `next build` 预渲染时报 `SQLITE_CANTOPEN`。
- 子表批量写入不要用 `createMany`（SQLite 不支持），要用嵌套关系（`tags: { deleteMany: {}, create: [...] }`）或逐条 `create`。
- 引擎二进制（`libquery_engine-*.node`）是平台专属，不要从本机拷到服务器 —— 见 [`docs/topics/部署与运维/`](docs/topics/部署与运维/index.md) §5.5。

**通用**
- 依赖版本不要凭惯性 / 目录名脑补，要以 `package.json` 为准（本仓 Next.js `16.3.3` + React `19.2.8`；`15-Blog` 只是外层文件夹编号）。
- 单一性 / 排他性不要只靠应用层校验，要下沉到存储引擎：声明 `@unique` / `@@unique` 兜底，业务层配 `upsert`。
- 不要写应用层伪幂等（Check-then-Act / TOCTOU）—— `findFirst` 查存在再 `if (existing) update else create` **绝非原子**，并发下必然双写；要落在一次原子操作上，且先问：**中间这段时间，状态会不会被别人改掉？**

### 领域踩坑索引（详情已外移）

> **动手改这些区域前，先查 [`docs/topics/踩坑记录/`](docs/topics/踩坑记录/index.md)** —— 完整的事故经过、错误信息特征与修复模式都在那里；下表只留触发词。

| 动手改什么 | 一句话提醒 | 详见 |
|---|---|---|
| 编辑器 / Milkdown | `nord` 是 `Config` 不是插件；实例引用走 `useInstance()`；**编辑器实例身份（`key`）绝不能跟着 URL 变** | [`01`](docs/topics/踩坑记录/01-编辑器.md) |
| 改编辑器句柄 / 取当前正文 | 句柄方法里**不要捕获 `editor` 实例**（StrictMode 会销毁重建，旧实例的 ctx 没有 `editorView`）；拿不到实例回空串，调用方用 `||` 兜底，别用 `??`（空串会把空正文存成草稿） | [`01`](docs/topics/踩坑记录/01-编辑器.md) |
| 正文图片不显示 / 图床图片 | 图床按 `Referer` 防盗链（语雀 `cdn.nlark.com` 带 Referer 直接 403）→ 图片节点统一 `referrerpolicy="no-referrer"`，CSS 兜不住 | [`01`](docs/topics/踩坑记录/01-编辑器.md) |
| 改表格行列增删 / 表格悬浮条 | 删完**必须在 dispatch 回调里收回选区**（否则相邻行/列继续高亮）；悬浮层必须按 key 复用节点（每次重建 = 悬停背景闪烁）；表头行与最后一行正文禁删；行条只有 16px、列条只有 26px 可用空间 | [`01`](docs/topics/踩坑记录/01-编辑器.md) |
| 代码块里 Ctrl+A 选到整篇 | Milkdown 的 code-block 自建 CodeMirror 且**没装 `defaultKeymap`** → `Mod-a` 漏给浏览器，选的是整篇。绑定要加在 `configureSharedCodeBlock` 的 `extensions` 里，ProseMirror 侧兜底在 `tools/codeBlock.ts` | [`01`](docs/topics/踩坑记录/01-编辑器.md) |
| ask 落库时序 / 卸载兜底 | 改写库时机要顺着「谁读这份数据」推一遍前端；`sendBeacon` 是归档的**第二条出口**，绕过 `postJson` | [`02`](docs/topics/踩坑记录/02-问答落库与数据模型.md) |
| 给消息加第四种角色态 | 先回答：**这条东西会不会被发给模型？** 会 → 按事件登记册走；不会 → 不许喂模型、不许改业务状态 | [`02`](docs/topics/踩坑记录/02-问答落库与数据模型.md) |
| 改 ask 流式 / 中断 | `abort` 不关流，必须同时接 `cancel()` + 自建 AbortController 切上游 | [`03`](docs/topics/踩坑记录/03-问答流式与模型通道.md) |
| 改 `finish_reason` 归一化 / 停因词汇 | 两套词（上游值 vs 我们自己的值）**别再归一化一次** —— 归一化必须幂等（`LoopModelCallResult.finishReason` 已是我们自己的值）；步级码不许冒充轮级结论 | [`03`](docs/topics/踩坑记录/03-问答流式与模型通道.md) |
| 免费模型通道不可用 / 加模型 Key | Key **只**走 `apiKeyEnc`（AES-256-GCM，主密钥 `ASK_MODEL_SECRET`），从后台表单填、接口只回掩码；老的双通道（`apiKeyEnv` 变量名）已删 —— 别再往 `.env` 里配模型 Key。自检 / 轮换：`pnpm exec tsx scripts/model-keys.ts check` · 一键轮换 `pnpm model-keys:rotate`（无停机三阶段：`pnpm exec tsx scripts/model-keys.ts prepare|reseal|finish`） | [`03`](docs/topics/踩坑记录/03-问答流式与模型通道.md) |
| 给推理模型设 `max_tokens` / 摘要或回答「一个字都没出」 | `max_tokens` 同时限制思考与正文；要限制正文长度必须另加思考 headroom（摘要路径 4,096），`outputTokens` 也含思考 token |[`03`](docs/topics/踩坑记录/03-问答流式与模型通道.md)|
| 改上下文圆环 / 固定开销估算 | 桶必须与真实请求**逐项同源**（工具条目 / 文章标题 / 会话 id）；写死的「今天恒 0」桶接上工具后会静默少算（2026-11-04：圆环 326 vs 真实 1,662） | [`03`](docs/topics/踩坑记录/03-问答流式与模型通道.md) |
| `prisma.ts` / 数据库备份 / 跑迁移 | WAL 下备份不能直接拷主文件，先 `wal_checkpoint(TRUNCATE)`；**跑 `prisma migrate` 前先停 dev server**（否则 `database is locked`） | [`部署与运维`](docs/topics/部署与运维/index.md) §3.4 |
| 文章 slug / 自动保存草稿 / 发布 | 库里的 `draft-` 是**系统占位**（只为满足非空唯一），任何一层都不许把它当对外 slug；判据在 `src/lib/site/slug.ts`，发布时服务端按**最终 slug** 拦（只发 `{published:true}` 也算）；**已发布文章的 `title`/`content` 只许随 `published:true` 改写**，自动保存只写 `draftTitle`/`draftContent` | [`04`](docs/topics/踩坑记录/04-数据库.md) |
| 觉得时间列读不出人话 | SQLite 里 `DateTime` 就是 **INTEGER 毫秒**，**别改列类型**（改了读侧全崩）；要好看用视图 `AskSessionEventReadable` / `AskUserQuotaReservationReadable`（**都固定东八区**，时间列名 `*Utc8`） | [`04`](docs/topics/踩坑记录/04-数据库.md) |
| 截图核对设计稿 / 浏览器看 dev server | 先确认模型能否读图；dev server 必须用 `localhost`（`127.0.0.1` 被 Origin 校验 403） | [`05`](docs/topics/踩坑记录/05-工作流程.md) |
| 改前后台共用的正文样式 | 作用域只许用**两边都有的类**（`.content .milkdown .editor`）；`milkdown-theme-nord` / `prose` 只有编辑器有，挂上去阅读器整组规则静默失效 | [`06`](docs/topics/踩坑记录/06-样式与主题.md) |
| 改目录 / 锚点跳转 / 吸顶导航 | 锚点落位要给吸顶栏留余量：`html { scroll-padding-top: 76px }`（52 栏高 + 1px 描边 + 23 呼吸，与 `.toc` 的 sticky `top` 同值）；带 `#hash` 直达到现在也不会自动滚（正文由 Milkdown 客户端渲染） | [`06`](docs/topics/踩坑记录/06-样式与主题.md) |
| 改选区高亮 / 主题相关样式 | `::selection` 的**底色与字色写同一条通用规则**（新页面自动生效，别再逐页登记）；代码区靠 `color: currentColor` 让 token 保留自身颜色，**不许删**；兜底只给固定深终端面；深色终端面别用会随主题重映射的 token；**ProseMirror 的 `.ProseMirror-hideselection` 只清底色，字色要自己补**（否则表格选区最后一格变深字）|[`06`](docs/topics/踩坑记录/06-样式与主题.md)|
| 改工具结果回填 / 写不可信围栏 | 定界符**不能让被围的内容自己写得出来**；围栏之外只许出现我们自己的字面量；**信封绝不落库**（库里只存载荷原文 + 脚注，线上与回放现封） | [`07`](docs/topics/踩坑记录/07-Agent提示词注入.md) |
| 改「发给模型的字节」与界面展示的边界 | **别把两样东西挤进一条消息**（选区块与用户原话各存一条 `user/message`）；界面只读提问那条 + `data.selection` | [`02`](docs/topics/踩坑记录/02-问答落库与数据模型.md) |
| 改步边界 / 工具事件坐标 | 一步 = 一次模型调用 + 它触发的全部工具（**工具不占步号**）；`step/end` 必须是该步**最后一条** | [`02`](docs/topics/踩坑记录/02-问答落库与数据模型.md) |
| 改事件日志写入 / flush 时机 | 两条写通道 ⇒ `seq` 顺序 ≠ 因果顺序。改 flush 前先问：**先发生的那条会不会后到？** 收尾关轮前必须先刷队列 | [`02`](docs/topics/踩坑记录/02-问答落库与数据模型.md) |
| 改「中断时什么算内容」/ 空正文轮不显示 | 「有内容」对模型**只看 text 块**、对用户**思考也算** —— 判据要写清是说给谁听的；界面把徽标 / 思考块 / 轨迹全挂在回答气泡上，`if (turn.answer)` 会让中断轮整块消失 | [`02`](docs/topics/踩坑记录/02-问答落库与数据模型.md) |
| 改门禁 / 护栏（eslint 规则、`scripts/check-*.mjs`） | 路径写死的护栏会随目录迁移**静默失效**（2026-10-14 查实：两块 `no-restricted-imports` 早已成摆设而 `pnpm lint` 全绿）。判据：**门禁只有能变红才算数** —— 故意注入一处违规跑一遍 | [`05`](docs/topics/踩坑记录/05-工作流程.md) |
| 改完路由 / 接口自测「没生效」 | dev server 可能在跑**旧编译**（`touch` 不够，改到内容才重编）。判据：临时改一句响应文案看服务端跟不跟 —— 别急着改业务逻辑 | [`05`](docs/topics/踩坑记录/05-工作流程.md) |

> 新增一条坑时：先判归属 → 写进对应文件（或新开 `08-xxx.md`）→ **同步更新本表**，否则 AI 扫不到。

