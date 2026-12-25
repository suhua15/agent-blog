# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **主要读者：中文技术读者**，从搜索引擎或技术社区落到单篇文章。目的是读一篇技术长文，读到不懂或想深挖的地方，能就着正文直接追问（「问一问」）。不是社交/订阅型社区用户，来不是为了刷信息流。
- **站主**：唯一作者与管理员。用后台的 Milkdown 所见即所得编辑器写中文技术文章，并维护标签、评论审核、用户与「问一问」。
- 参与门槛：发表评论与使用「问一问」的免费通道都需登录；评论默认 `pending`，人工审核通过后才公开。

（用户已在本次访谈确认：主要读者为中文技术读者；不设第二类主要受众。）

## Product Purpose

一个中文技术写作站点：作者写长篇技术文章，读者按单篇阅读。成功意味着——读者读完一篇能被理解到的深度不止于原文，遇到疑问就地追问即可继续，不必跳出页面去别处搜。

## Positioning

**追问锚定在正文段落上**。读者在文章里划词提问，引用行随提问留档、随会话累积，多轮追问全程围绕「当下读的这一段」，而不是一个与文章脱节的通用聊天框。

成本路径作为产品机制一并明确：免费额度是站主出资的公共池（`AskUserQuota.limitTokens` 为首次创建时的**终身快照**，默认 100000 token），承担让读者零配置跑通第一轮；**长期成本由读者自绑 API Key 承担**（用户 Key 只留在浏览器，服务端零落盘）。免费池因此必须按预检阻断 + 预扣/结算记账，防止被无限刷。

## Operating Context

- **写作**：后台 `/admin` 的「写文章」视图，Milkdown V7 所见即所得；发布设置为标题 / slug / 标签 / 发布-草稿；正文自动保存。
- **阅读**：文章详情页含可收起目录、阅读设置悬浮球、上一篇/下一篇、讨论区；正文可划词提问。
- **审核**：新评论一律 `pending`，站主在后台「评论管理」改判 `pub`/`denied`；`denied` 对前台不可见。
- **运维**：单实例部署（PM2 + 宝塔 + Nginx 反代），数据落 SQLite（开 WAL，每日定时备份）；访问统计由前台 beacon 写 `Visit`。站点不使用 Vercel。大陆节点需 ICP 备案。
- **术语**：文章域一律用 `Article`（`Post` 已全量改名）；伪终端内容契约是 `TerminalLine` / `TerminalSegment`，文本为纯内容，间距由渲染层按 `indent`/`commentCol` 决定；读者侧的划词问答对用户叫「问一问」，代码前缀为 `Ask*`。

## Capabilities and Constraints

**已落地**（详见 `docs/topics/项目架构与现状.md`）：前台首页 / 文章归档（搜索 + 分页）/ 文章详情（Milkdown 只读渲染同构）/ 登录注册与邮箱验证、找回密码；后台仪表盘 / 文章管理 / 写文章 / 标签管理 / 评论管理 / 用户管理 / 「问一问」控制台；访客 PV 统计。

**技术约束**（改动时必须遵守）：

- Next.js 16.3.3 App Router + React 19 + Prisma + SQLite；`src/proxy.ts`（Next 16 中 `middleware.ts` 的更名形态）拦截 `/admin/*` 与 `/api/admin/*`，且每个管理接口内部二次校验 `role === 'admin'`。
- Prisma Client 生成在 `src/generated/prisma`（自定义 output），只能从 `@/generated/prisma/client` 引入；SQLite 的 `DATABASE_URL` 必须是绝对路径。
- SQLite 不支持 `createMany`；唯一性/排他性必须由 `@unique` / `@@unique` 在存储引擎兜底；禁止应用层 check-then-act 伪幂等。
- 组件 CSS 零硬编码色值（`scripts/check-css-tokens.mjs` 门禁，接入 `pnpm lint`）。
- 验证只跑 `pnpm lint` + `pnpm exec tsc --noEmit`；`pnpm build` / `pnpm smoke` 只在明确要求发版验证时跑。

**明确未定**（不要当成已完成）：限流与安全加固（P5）、正式上线部署（P6）、单元/组件测试框架（暂缓）、后台「我的评论」「设置」两个占位视图、站点是否已上线对外访问。

## Brand Commitments

- **名称**：`suhua.site`，唯一出处 `src/config/site.ts`。2026-09-30 已全仓订正旧域名 `suhua.dev`（`docs/`、`AGENTS.md`、`docs/design/prototypes/*.html`、`.env.example`、`scripts/smoke.sh` 注释）；界面文案核对自 `src/components/home/HeroSection.tsx:15` 与 `src/app/(site)/login/page.tsx:23`。**仍待处理**：本地 `prisma/dev.db` 的 `site_settings.siteName` 值仍是 `suhua.dev`（gitignored，属运行时数据而非文档）。
- **既有文案**：顶栏路径显示 `~/suhua/blog`；页脚「由终端、咖啡与深夜的 ⌘+S 驱动」；联系邮箱 `hello@suhua.site`。
- **语言**：全站中文优先 —— 界面文案、文档、写作语言都是中文。
- **视觉身份有既成约束（本文件不展开）**：配色唯一权威是 `docs/design/00-配色方案说明.md`（深空黑 + 鎏金 + 紫罗兰；全站禁止绿色、禁止第二种发光色）；图标统一用 `lucide-react`（`docs/topics/图标统一方案.md`）。

## Evidence on Hand

- **真实**：`docs/` 下的设计、技术、专题文档是真实且持续维护的项目文档，可作为事实来源。
- **占位（不得当作真实内容引用、展示或据以设计）**：`src/data/articles.ts`（5 篇文章标题）、`src/data/stats.ts`（首页统计条 `8+ / 42 / 12 / ∞`）、`src/data/projects.ts`（4 个项目卡）、`src/data/about.ts`（关于页伪终端内容）全部标注为 P1 静态占位。用户已确认：文章将来会替换为其本人撰写的真实文章。
- **不存在（严禁编造）**：真实文章正文与阅读量基准、真实读者数/评论数、用户评价与案例、任何商业数据。`src/config/site.ts` 中 GitHub / X / RSS 链接 `href` 目前是 `#`，尚未确定。

## Product Principles

1. **阅读优先**：每个界面都服务于「读完一篇中文技术长文」；正文排版、目录、阅读设置优先于任何装饰。
2. **追问属于阅读本身**：引用锚定读者当下读的那一段，多轮追问不打断阅读流；它不是通用聊天框，也不该被当成独立产品另起一套。
3. **成本可预期且不可被滥用**：免费额度按终身快照计量、准入预扣、结算释放；长期成本归读者自绑 Key，服务端永不接触用户 Key。
4. **写读同构**：后台编辑器与前台只读渲染共用同一套 Milkdown 排版，作者所见即读者所得。
5. **单人可运维**：单实例 + SQLite + 每日备份即可承载全站；不引入需要专职运维的依赖。
