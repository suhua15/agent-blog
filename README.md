# agent-blog

把 Agent 嵌入博客系统：读者在正文里划词提问，模型带着**选区、所在小节与站内检索结果**多轮作答。

一个可以直接跑起来的 Next.js 全栈博客（前台 + 后台 + 划词问答），外加一套自研的 agent 运行时：循环内核、事件溯源存储、工具执行闸、额度记账与提示词注入围栏，没有引入 LangChain 一类编排框架。

![首页](docs/assets/home.png)

## 功能

**前台**

- 首页 / 文章归档（标题与标签搜索 + 分页）
- 文章详情：Milkdown 同构排版、可收起目录、阅读设置、上一篇 / 下一篇、讨论区
- 划词提问「问一问」：选区锚定、多轮追问、引用与轨迹留档
- 登录 / 注册（邮箱验证）/ 找回密码

**后台 `/admin`**

- 仪表盘（真实 PV 统计与趋势）、文章管理、写文章（Milkdown 所见即所得）、标签管理
- 评论管理（新评论一律 `pending`，人工改判 `pub` / `denied`）、用户管理（角色与封禁）
- 问答看板：大盘概览 / 免费模型池管理 / 全站问答审计 / 主流大模型价格维护 / 故障管理

**划词问答（服务端免费路径）**

![划词提问](docs/assets/ask.png)

- 服务端 agent 循环：模型调用 → 只读工具 → 回填结果 → 收尾作答
- 四个只读工具：`read_current_article_section`、`list_article_sections`、`search_article_snippets`、`read_other_article_section`
- 护栏：步数 / 累计 token / 墙钟 / 连续工具失败熔断
- 工具闸门：参数校验 / 同轮指纹去重 / 每日额度 / 熔断
- 上下文管理：工具结果裁剪 → 超阈值摘要；单会话预算与在途持有记账
- 站内检索 RAG：中文分词 + FTS5 / BM25 + 向量双路召回、融合与 MMR 去重
- 模型通道：同通道最多 3 次重试 + 跨通道 failover

## 架构

```mermaid
flowchart LR
  Browser["浏览器"] --> Next["Next.js<br/>页面 / API / 后台"]

  Next --> Site["认证 · 限流 · 站点配置"]
  Next --> Ask["划词问答<br/>服务端 agent 循环"]

  Ask --> Tools["只读工具 ×4"]
  Tools --> RAG["站内检索<br/>FTS5 + 向量"]
  Ask --> Pool["免费模型池<br/>Key 加密落库"]
  Pool --> Upstream["上游模型 API"]
  Ask --> Events[("AskSessionEvent<br/>只追加事件日志")]

  Site --> DB[("SQLite · Prisma")]
  RAG --> DB
  Events --> DB
```

- **唯一真源**：问答的消息、工具轨迹、用量、气泡都是 `AskSessionEvent` 的读模型投影；`seq` 与写入同事务分配。
- **Key 只在服务端**：模型 Key 用 AES-256-GCM 加密落库（主密钥 `ASK_MODEL_SECRET`），后台表单填写、接口只回掩码。
- **注入围栏**：文章正文、选区与工具结果统一套不可信信封，定界符由内容之外、事后才分配的种子派生。
- **额度记账**：开轮前预扣、步进更新在途持有、步末按实收结算；只有台账真正耗尽才锁定周期。
- **RAG**：`ArticleChunk` + `chunk_fts` + 向量行；索引按块文本指纹判新鲜度，可增量重建。

更细的机制说明见 [`docs-v2/`](docs-v2/系统总览.md)。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 | Next.js `16.3.3`（App Router；`middleware` 在本版为 `src/proxy.ts`）+ React `19.2.8` |
| 语言 | TypeScript |
| 数据 | Prisma `6.19.3` + SQLite（WAL） |
| 编辑器 | Milkdown `7.22.1` 所见即所得，前台只读渲染与后台编辑同构 |
| 样式 | CSS Modules + 全局语义 token（`scripts/check-css-tokens.mjs` 禁止组件 CSS 硬编码色值） |
| 图标 | lucide-react |
| 模型接入 | OpenAI 兼容接口（默认端点覆盖 dashscope / siliconflow / openrouter / openai） |
| 部署 | 单机 Node + PM2 + Nginx + SQLite；`ecosystem.config.js` 与 `scripts/deploy-server.mjs` 已入库 |

## 快速开始

环境以本机验证过的版本为准：**Node.js 22 + pnpm 11**（包管理使用 `pnpm-lock.yaml`）。

```bash
pnpm install                            # postinstall 会自动执行 prisma generate
cp .env.example .env                    # 按下方说明修改 DATABASE_URL 等配置
pnpm exec prisma migrate deploy         # 建库 / 应用迁移
pnpm prisma db seed                     # 写入示例文章与管理员账号
pnpm dev                                # http://localhost:3000
```

可选步骤：

```bash
pnpm exec tsx scripts/build-geo-regions.ts   # 生成游客归属地词典 data/geoip-regions.json（不入库）
pnpm exec tsx scripts/rag.ts reindex --all   # 重建站内检索索引（需要先在后台配置 embedding 通道）
```

### 环境变量

`.env.example` 里是完整示例，关键是四项：

| 变量 | 作用 |
| --- | --- |
| `DATABASE_URL` | SQLite 的**绝对路径**，例如 `file:/absolute/path/to/agent-blog/prisma/dev.db`；相对路径会让 `next build` 报 `SQLITE_CANTOPEN` |
| `NEXT_PUBLIC_SITE_URL` | 站点对外访问地址，用于拼接邮件激活 / 重置链接 |
| `SMTP_*` | 邮件发信配置；留空时自动切换为控制台打印模拟发信，不阻塞本地调试 |
| `ASK_MODEL_SECRET` | 模型 Key 加密主密钥，格式 `k<版本>:<32 字节 base64>`；可用 `node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))"` 生成 |

其他可选变量：

- `ADMIN_NAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD`：seed 管理员账号，未设置时默认 `suhua` / `suhua@admin.dev` / `admin123`。
- `GUEST_IP_SECRET`：游客免登录问答的 IP 标识密钥；未设置时游客问答关闭。
- `GEO_REGION_FILE`：游客归属地词典路径，默认 `data/geoip-regions.json`。

**让「问一问」跑起来**：配好 `ASK_MODEL_SECRET` 后，在后台「问答看板 → 免费模型池管理」里填写模型通道（服务端加密入库、界面只回掩码），启用后用 `pnpm exec tsx scripts/model-keys.ts check` 确认每条通道都取得到 Key。Key 轮换用 `pnpm model-keys:rotate`。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 开发服务器 |
| `pnpm lint` | ESLint + 客户端边界 / CSS 色值 / 文档一致性等门禁 |
| `pnpm exec tsc --noEmit` | 类型检查 |
| `pnpm smoke` | 接口冒烟（独立 `smoke.db`，不碰 `dev.db`） |
| `pnpm e2e:ui` | Playwright + Midscene UI 回归（上游模型请求由 fixture 打桩） |
| `pnpm exec tsx scripts/rag.ts stats` | RAG 索引状态；另有 `reindex --all/--stale/--changed`、`verify`、`fill-missing`、`check`、`eval` |
| `pnpm exec tsx scripts/model-keys.ts check` | 检查免费模型池 Key 可解密性 |
| `pnpm model-keys:rotate` | 轮换模型 Key 加密主密钥（停机窗口；无停机三阶段见脚本说明） |
| `pnpm build` / `pnpm build:server` / `pnpm start` | 构建与启动；2G 内存机器发版用 `build:server` |
| `pnpm deploy:server` | 线上发版脚本：迁移 → 生成客户端 → 停应用 → 构建 → 拉起 |

## 目录结构

```text
src/
├── app/                 路由：前台 (site) / 后台 admin / API
├── components/          按域分组：articles / ask / editor / admin / home / layout / ui …
├── agent/               服务端 agent 运行时
│   ├── loop/            零 IO 循环内核：步边界、护栏、工具批
│   ├── driver/          唯一 IO 边界：模型调用、重试编排、收尾
│   ├── events/          事件类型注册表、写入器、投影
│   ├── tool/            四个只读工具、注册表、统一执行闸
│   ├── rag/             切块、分词、向量、FTS5、融合、排序
│   ├── quota/           周期额度、预扣与结算
│   ├── models/          免费模型池、通道池、Key 加解密
│   ├── context/ prompt/ stream/ turns/ upstream/ session/
├── lib/                 认证、限流、Prisma 单例、站点工具
├── data/                P1 占位内容
├── config/ types/       站点配置与跨层类型
prisma/                  schema、迁移、seed
eval/                    RAG 与端到端评测集、脚本、基线
docs-v2/                 按机制组织的当前实现说明（入口：系统总览.md）
docs/                    设计文档、专题、决策记录（ADR）、踩坑记录
scripts/                 门禁、冒烟、RAG、模型 Key、部署与探针脚本
```

## 验证与评测

日常验证：

```bash
pnpm lint
pnpm exec tsc --noEmit
```

项目**没有单元测试框架**：用接口冒烟（`scripts/smoke.sh`）、UI 回归（`scripts/e2e-ui.sh`）与文档一致性门禁兜住边界。评测资产在 `eval/`：

- `eval/rag/`：站内检索用例与离线评测（`scripts/rag.ts eval`）。
- `eval/e2e/`：端到端评测（用例、套件、判分器、基线与报告），方案见 [`eval/e2e/spec/端到端评测方案.md`](eval/e2e/spec/端到端评测方案.md)。

## 文档

- [`docs-v2/系统总览.md`](docs-v2/系统总览.md) —— 五分钟了解全站地图与运行面
- [`docs-v2/阅读路线.md`](docs-v2/阅读路线.md) —— 按目标选择阅读顺序
- [`docs/index.md`](docs/index.md) —— 完整文档索引
- [`DESIGN.md`](DESIGN.md) —— 视觉与设计 token 的唯一权威
- [`PRODUCT.md`](PRODUCT.md) —— 产品事实、定位与证据边界
- [`docs/design/02-技术方案.md`](docs/design/02-技术方案.md) —— 技术选型、架构、数据模型与 API
- [`docs/topics/部署与运维/index.md`](docs/topics/部署与运维/index.md) —— 单机部署、备份与扩容

## License

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE)

本项目采用 **MIT + No Capture License（MITNC-1.1）**：对非排除方等同于 MIT 的宽松条款；对以公共数据训练模型、同时限制公众研究或只向少数人开放前沿能力的 AI 实验室（及其关联方、代理、相关服务）不授予任何权利。它属于 **source-available** 协议，不是 OSI 认可的开源协议，与 GPL/AGPL 不兼容。完整条款以 [`LICENSE`](LICENSE) 为准，协议原文见 <https://github.com/the-shop/mitnc>。

## 已知边界

- 站内文章与首页统计目前是占位内容（`src/data/*.ts`），用于演示；评测语料为自建文档。
- 只有服务端免费路径一条问答通道；浏览器自绑 Key 的旁路未保留。
- 存储是单文件 SQLite，按单实例部署设计；多实例需要先解决单写者问题。
- 部署脚本与运维文档以单机 2 核 2G + PM2 + Nginx 为参考形态，可按实际环境调整。
