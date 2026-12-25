# 02-Agent 化目标架构（设计推演）

> 返回 [Agent 化专题根索引](index.md) · 现行实现见 [`docs-v2/划词问答/总览.md`](../../../docs-v2/划词问答/总览.md)
> 本文是 **2026-09-13 ~ 09-19 的设计稿**（当时「未动代码」，如今大部分已落地）。
>
> ⚠️ **2026-09-23 复核：本文的存储形态已被取代，读之前先看这条。**
> - §2.3 的 **`AskStep` 表已随事件日志重做删除**（迁移 `20260921172530_drop_legacy_ask_tables`）。步骤现在是 `step/start` / `step/end` / `tool/call` / `tool/result` 事件，由 `sessionProjection.ts` 投影成 `steps` 读模型（形状仍是 `AgentStepEvent`）；消息历史 / 气泡 / 用量同理。**现行设计的权威是 [`07-会话事件日志与dsh对齐.md`](07-会话事件日志与dsh对齐.md)。**
> - §3 的设计稿帧名是 `step` / `tool_call` / `tool_result`；现行实现为 `step` / `tool` / `status` 帧 + `delta.channel`，共用抽象仍是 `AgentStepEvent`（见 [`07`](07-会话事件日志与dsh对齐.md) / [`11`](11-服务端循环.md)）。
> - §2.2 里「回放块」那套（`ownKey/contextCache.ts`）**已于 2026-09-21 废除并删除**：工具结果就是历史里的一条 `tool/result` 事件，不需要「冻结 + 取回」。
>
> **本文写的是架构推演**（`AskStep` 表、帧协议、循环状态机、工具注册表）。
> - 免费路径的额度 / 预扣 / 结算 → [`免费路径/`](免费路径/index.md)
>
> ⚠️ 原「双钱路（自费路径 + 免费路径）」已随 2026-10-11 自费路径代码整体删除作废；现行只有服务端循环一条执行路径。

---

## 1. 目标架构总览

```
                    ┌──────────── 前端（浏览器）─────────────┐
                    │  AskConversation                      │
                    │   ├─ 消息气泡（AskMessageItemView）    │
                    │   └─ ★ 执行轨迹时间线（新增，读 step 帧）│
                    └───────────────────┬───────────────────┘
                                        │ 服务端 loop
                                        ▼
        ┌───────────────────────────────────────────────┐
        │ POST /api/ask/sessions/[id]/stream             │
        │  ┌─────────────────────────────────────────┐  │
        │  │ ★ Agent Loop 状态机                     │  │
        │  │  model_call ⇄ tool_call                 │  │
        │  └─────────────────────────────────────────┘  │
        │        │                     ▲                │
        │        ▼                     │                │
        │   ★ 工具执行器          ★ 工具结果回填          │
        └────────┬─────────────────────┬────────────────┘
                 │                     │
                 ▼                     ▼
        ┌──────────────────┐   ┌──────────────────────┐
        │ SQLite           │   │ 上游 Provider（服务端  │
        │ Ask* + AskStep★  │   │ 环境变量里的 Key）     │
        └──────────────────┘   └──────────────────────┘
```

★ = 新增。

---

## 2. 核心决策一：工具过程另开 `AskStep` 表，**不给 `AskMessage` 加第四种 role**

### 2.1 为什么不能加 role（有本次的真实代价为证）

刚加的 `system` 第三态，**一个 role 牵动了 8 个分叉点**：

| 位置 | 联动内容 |
|---|---|
| `src/agent/session/readModels.ts` | 喂模型的历史查询加 `role: { in: ['user','assistant'] }` |
| `log/route.ts` | role 白名单 + `provider`/`protocol` 默认值 |
| `log/route.ts` | **模式晋级守卫**：system 不得把会话从 `free` 改成 `mixed` |
| `conversation/index.tsx` | 前端续聊历史过滤 |
| `conversation/index.tsx` | 气泡渲染分支 |
| `useAskMessages.ts` | 占位消息原地转 system |
| `askConsole/services/handleSend.ts` | 工作台续聊历史过滤 |
| `AskAdminManager.tsx` | 审计抽屉标注「系统提示」（2026-09-18 起与消息正文一起交给共享组件 `AskMessageItemView` 的 `metaLabel`，不再自渲染） |

而工具调用**结构上装不进这个模型**：一轮 assistant 可以**并列发起 N 个 `tool_calls`**，每个有独立的参数、结果、耗时、状态，还要多步循环。`AskMessage` 是「一行一条消息」，硬塞只会把上面 8 个分叉点再复制一遍。

### 2.2 关键论证：工具结果**不进 `AskMessage`**，但**要回放**

> ⚠️ **2026-09-16 修正（本节原有结论已被推翻一半，务必读到底）**

有人会担心「历史追问需要上一轮的工具结果」。当初的结论是「**明确不回放**」，理由是成本可控、避免污染上下文、
以及「assistant 的最终回答本身已含工具结论」。**这个结论在 2026-09-16 首次真实使用后被推翻**：
追问同一节时，模型要么重新调一次工具（多花一次模型调用的钱），要么只能凭自己写的摘要硬答（可能答飘）。

修正后的定稿分成两件事，别再混为一谈：

| 问题 | 定稿 |
|---|---|
| 工具消息（`assistant.tool_calls` 与 `role:'tool'`）要不要进 `AskMessage`？ | **不进**。原论证成立：一轮可并列 N 个调用，`AskMessage` 一行一条装不下；加 `tool` 第四态要碰 8 个分叉点。工具过程另有去处：`AskStep` 轨迹表 |
| 工具**结果**要不要回放给后续轮次？ | **要**。当时的做法（P0-1）：每轮读到的小节被冻结成「回放块」，按**归档助手消息 ID** 存在浏览器内存里，下一轮装配历史时取回、拼进**提问回合的尾部**（`ownKey/contextCache.ts` + `ownKey/driver/loopDriver.ts` 的 `getReadSections`）。⚠️ **2026-09-21 起换法**：回放块机制整块删除 —— 工具结果天然留在历史里（`tool/result` 事件），下一轮装配直接投影出来 |

**不新增 role，也不新增列** —— 回放块是**文本**，它既不进 `AskMessage.content`（那会让界面冒出原文堆），
也不伪造 assistant 发言，而是拼进当轮 user 消息。完整设计（含位置必须在序列尾部的前缀缓存理由、
存储为何先用内存）见 [`05-上下文与成本策略.md`](05-上下文与成本策略.md) §三 / §四。

### 2.3 `AskStep` 表设计（草案）

**run 的锚点用「本轮的 user 消息」**，而不是新建 `AskRun` 表——因为 user 消息在本轮最开头就已落库，工具步可以在执行过程中**渐进落库**（不是等整轮结束才写），刷新页面能看到进行到哪一步。

```prisma
model AskStep {
  id            String      @id @default(cuid()) /// 步骤唯一主键
  sessionId     String                           /// 所属会话
  session       AskSession  @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  userMessageId String                           /// 本轮提问的消息 ID —— 一次 run 的锚点
  stepIndex     Int                              /// run 内步序（从 1 开始）
  kind          String                           /// 'model' = 一次模型调用 | 'tool' = 一次工具执行
  status        String                           /// 'running' | 'ok' | 'error' | 'aborted'
  toolName      String?                          /// kind='tool' 时的工具名
  toolArguments String?                          /// 工具入参（JSON 字符串，按上界截断；**不脱敏**）
  toolResult    String?                          /// 工具出参（JSON 字符串，截断到 N 字符）
  model         String?                          /// kind='model' 时实际使用的模型代号
  inputTokens   Int?                             /// 该步输入 token
  outputTokens  Int?                             /// 该步输出 token
  latencyMs     Int?                             /// 该步耗时
  errorCode     String?                          /// status='error' 时的错误码
  createdAt     DateTime    @default(now())      /// 步骤开始时间
  finishedAt    DateTime?                        /// 步骤结束时间（running 时为 null）

  @@index([sessionId, createdAt])
  @@index([userMessageId, stepIndex])
}
```

**要点**
- 与 `AskMessage` 是**一对多**：一条 user 消息（run）→ N 条 `AskStep` → 一条 assistant 消息。
- `AskStep` 不参与喂模型的上下文组装，只服务「展示 + 审计 + 排查」。
- SQLite 不支持 `createMany`，工具步**逐条 upsert**（步数上限 8，量级安全）。批量归档走 `POST /api/ask/sessions/[id]/steps`，单次最多 20 条。
- 与既有约束一致：`onDelete: Cascade` 跟随会话删除。

> ✅ **已实施（2026-09-16）**，各部件落点如下：
>
> | 部件 | 代码落点 |
> |---|---|
> | 表结构 | `prisma/schema.prisma` 的 `model AskStep`（迁移 `20260916031642_add_ask_step`） |
> | 事件抽象（🌐 公共） | `src/agent/events/steps.ts`（类型 / 上界 / 纯函数 / 事件构造） |
> | 写入端点 | `src/app/api/ask/sessions/[id]/steps/route.ts`（批量原子 upsert） |
>
> **落地时对上面的草案做了三处偏离（以代码为准，草案不再回改）**：
>
> 1. **主键改由客户端生成**（`id String @id`，去掉 `@default(cuid())`）：归档队列会重试，
>    而「写成功但响应丢了 → 再写一次」是重试最常见的成因。客户端生成 ID 让重复投递靠主键冲突收敛成
>    **幂等成功**，同时让 `userMessageId` 在**提问那一刻就已确定**，不必等服务端回执。
>    `AskMessage` 也一并支持客户端传 `messageId`（同一套幂等语义）。
> 2. **`userMessageId` 不设外键**（只是带索引的普通 `String`）：步骤可能**先于** `AskMessage` 行到达
>    （离线重试队列的固有形态），设了引用完整性会让先到的步整条写不进去、轨迹直接断档。
> 3. **`AskMessage.id` 也改为「由写入方生成」**（2026-09-16 追加，草案里没有这一条）：
>    既然步骤主键由客户端生成，那条被它锚定的 user 消息也必须如此 —— 否则同一列会同时出现
>    「服务端 cuid」与「浏览器 UUID」两种物种，读一行的人得先问「这是哪条路径写的」。
>    做法：删掉 `@default(cuid())`，三处 `create`（免费路径的提问与结算、归档端点）都显式给 `id`；
>    **漏传会被 `tsc --noEmit` 拦住**（生成的 CreateInput 里 `id` 已变必填），不靠记性。
>    存量行仍是 cuid（历史事实，不重写）。
> 4. **增列 `updatedAt`**（步骤会从 `running` 更新到终态），并用 `@@unique([userMessageId, stepIndex])`
>    在**存储层**兜住「同一 run 内步序唯一」。而「**状态不得回退**」由写入端点的**原子条件**保证 ——
>    `where: { id, sessionId, status: { notIn: 终态 } }`，写不进去就说明已是终态，而不是靠「先查再写」（那是 TOCTOU）。
>
> ⚠️ **2026-09-23 复核**：这张表**已随事件日志重做删除**（`20260921172530_drop_legacy_ask_tables`）。上面的列名、迁移号与四条偏离都是**设计留痕**；
> 步骤现在的落点是事件日志的 `step/start` / `step/end` / `tool/call` / `tool/result`（`sessionProjection.ts` 投影成 `steps` 读模型，形状仍是 `AgentStepEvent`，见 [`07`](07-会话事件日志与dsh对齐.md) §3.3 / §6）。
> 「run 的锚点」也换了承载：不再是 `userMessageId` 列，而是事件日志的 `turn` 坐标 + 提问事件 `data.message.id`。

---

## 3. 核心决策二：帧协议扩展（向后兼容）

现有 6 种帧**一个都不改**，只做**加法**：

```ts
export type StreamFrameType =
  | 'meta' | 'delta' | 'usage' | 'quota' | 'done' | 'error'   // 现有 6 种，语义不动
  | 'step' | 'tool_call' | 'tool_result';                      // ★ 新增 3 种

/** ★ 新增：一个步骤的开始 / 结束 */
export interface StreamStepFrame {
  type: 'step';
  stepIndex: number;
  kind: 'model' | 'tool';
  status: 'running' | 'ok' | 'error';
  toolName?: string;   // kind='tool' 时
  title?: string;      // 给用户看的一句话，如「正在检索 §2.1 架构设计」
  latencyMs?: number;  // status 为 ok/error 时
}

/** ★ 新增：模型请求调用工具（参数已增量拼装完成） */
export interface StreamToolCallFrame {
  type: 'tool_call';
  stepIndex: number;
  toolName: string;
  arguments: Record<string, unknown>;
}

/** ★ 新增：工具执行结果 */
export interface StreamToolResultFrame {
  type: 'tool_result';
  stepIndex: number;
  toolName: string;
  ok: boolean;
  summary: string;     // 一句话结果，如「命中 3 个小节」
  preview?: string;    // 截断后的内容预览，供前端展开
}
```

**唯一的既有帧改动**：给 delta 加**可选**字段，区分「中间过程文本」与「最终回答文本」——

```ts
export interface StreamDeltaFrame {
  type: 'delta';
  text: string;
  phase?: 'answer' | 'step';   // ★ 可选；缺省 = 'answer'，老前端解析不受影响
}
```

**为什么必须区分**：开工具后，模型会在调用前/调用间吐文本（「我先查一下第 2 节……」）。不区分的话，这些过程文本会和最终答案糊在同一个气泡里，用户无法分辨。

**前端渲染**：`step` / `tool_call` / `tool_result` 三帧驱动一个**执行轨迹时间线**组件，与消息气泡并列展示；`phase='step'` 的 delta 追加到时间线的当前步骤，不追加到最终答案气泡。

> ⚠️ **本节是设计推演**：现行线上帧是 `step` / `tool` / `status` + `delta.channel`（见 [`11`](11-服务端循环.md) §10.4 / §11.6），抽象类型仍是 **`AgentStepEvent`**：
>
> ```
> src/agent/events/steps.ts    AgentStepEvent（共用抽象）
>         └─ 映射成 step / tool / status NDJSON 帧，并写入事件日志
> ```
>
> **这层抽象必须先定**，否则前端时间线会直接吃帧类型，后续接入时就要重写组件。

---

## 4. 核心决策三：Agent Loop 状态机

```
   ┌──────────────────────────────────────────────────────────┐
   │                    预算护栏（硬上限）                      │
   │  MAX_STEPS（实际落地 = 8）｜ 累计 token ｜ 墙钟（服务端循环 180s）            │
   │  客户端断开 → 立即切断上游并结算（沿用现有双信号 + 断边）    │
   └──────────────────────────────────────────────────────────┘

   [组装上下文]
        │
        ▼
   ┌─────────────┐   model 帧(running) → 流式 delta
   │  model_call │──────────────────────────────┐
   └─────────────┘                              │
        ▲                                       ▼
        │                            ┌──────────────────────┐
        │                            │ finish_reason?       │
        │                            └──────┬────────┬──────┘
        │                       无 tool_calls │        │ 有 tool_calls
        │                                   ▼        ▼
        │                          [收尾：结算 + done]  ┌──────────────┐
        │                                            │ tool 帧 ×N   │
        │                                            │ 执行工具     │
        │                                            │ 结果回填消息  │
        │                                            └──────┬───────┘
        └───────────────────────────────────────────────────┘
                         stepIndex++ （超上限 → 强制收尾）
```

**关键实现点**

1. **`delta.tool_calls` 增量拼装**：OpenAI 协议里 tool 调用的参数是**分片**下发的，按 `index` 累加字符串再 `JSON.parse`。现有 SSE 解析器（只读 `delta.content`）必须重写，抽成独立可测模块（即 `src/agent/upstream/sse.ts`，2026-09-14 已落地），并在尾部 buffer 处理上补全（现状只处理一次）。
2. **工具消息回填**：给模型的消息序列追加 `{ role: 'assistant', tool_calls: [...] }` + 每个调用对应一条 `{ role: 'tool', tool_call_id, content }`。**注意这是发给上游的临时消息，不落 `AskMessage` 表**（见 §2.2）。
3. **结算是唯一的、幂等的**：`settled` 守卫已有，扩展为覆盖「正常 / 中断 / 异常 / 步数超限」四种收尾，全部走同一条收尾路径（免费路径现为 `src/agent/turns/settlement.ts` 的 `finishTurn()`）。
4. **预算护栏先于调用判断**：每一步开跑前检查剩余额度与步数，超限则强制收尾并给用户一句明确说明（而不是静默截断）。
   > ⚠️ **2026-09-16 修订**：预算护栏由**免费路径**的额度池派生，且步数上限必须为**最终作答**留出一步 —— 完整定稿见 [`05-上下文与成本策略.md`](05-上下文与成本策略.md) §二（护栏分「结构 / 预算」两类）与 §五。

---

## 5. 核心决策四：工具注册表 + 服务端执行

### 5.1 执行位置

问答只有免费路径一条：Key 与循环都在服务端，工具直接函数调用；原浏览器 loop 与 `POST /api/ask/tools/[name]` 端点已随 2026-10-11 自费路径代码整体删除而消失。

| 事项 | 现行设计 |
|---|---|
| 工具定义 | 纯数据模块 `src/agent/tool/shared/contract.ts`（零 Node 依赖，可被客户端 import）+ 声明表 `src/agent/tool/registry.ts`，服务端与客户端共用同一份 |
| 工具计数 | **工具调用单独计数**（按用户 / 按日），与 token 额度分离；超限则禁用工具、退化为纯问答（优雅降级，不是报错） |
| 目录分层 | 目录与单向依赖铁律见 [`docs-v2/划词问答/总览.md`](../../../docs-v2/划词问答/总览.md) |

### 5.2 工具定义接口（草案）

```ts
export interface AskToolDefinition {
  name: string;                  // 如 'read_other_article_section'
  description: string;           // 给模型看的自然语言说明（直接影响调用准确率）
  parameters: Record<string, unknown>;  // JSON Schema，OpenAI tools 协议
  readOnly: boolean;             // P1 只允许 true；写工具走 P2 的 HITL 流程
  title: (args: Record<string, unknown>) => string;  // 生成给用户看的一句话（时间线用）
}
```

定义（纯数据）与执行器分文件 —— 2026-09-16 落地为 `src/agent/tool/registry.ts`（声明表 + 执行闸门）与 `src/agent/tool/shared/contract.ts`（零依赖的工具名 / 错误码字面量）；服务端工具执行器现为 `src/agent/tool/registry.ts` 的 `executeToolCall`。

### 5.3 首批工具（P1，只读、零风险、零新增依赖）

| 工具名 | 作用 | 数据来源 |
|---|---|---|
| ~~`lookup_section`~~ | ~~按文章 slug + 小节标题取该小节全文~~ → **已并入 `read_other_article_section`**（见下方 2026-09-19 更新） | — |
| `search_article_snippets` | 全站文章关键词检索，返回**命中的小节标题 + 片段** | ✅ **2026-09-18 已实施**：`src/agent/tool/searchArticleSnippets.ts`（只查已发布文章；SQL `LIKE` 粗筛 + JS 字面量精排），检索算法见 [`12-站内检索RAG方案.md`](12-站内检索RAG方案.md) |
| `read_other_article_section` | 按文章 id（+ 小节名）读其它文章的**某一节正文**（截断；2026-11-03 入参由 slug 改为 article id） | ✅ **2026-09-19 已实施**：`src/agent/tool/readOtherArticleSection.ts`（只查已发布文章；一次读一节 + 附全文小节大纲），见 [`13-站内检索RAG实施方案.md`](13-站内检索RAG实施方案.md) |
| `list_related` | 按标签列出相关文章 | `ArticleTag` / `Tag` |

> **P1 明确不引入向量库 / embedding**：博客量级用 SQLite 全文检索足够，引入向量库会带来部署与成本复杂度，收益不成比例。这条边界写死，避免范围蔓延。

> ✅ **2026-09-16 已落地的 `read_current_article_section`**（读**当前页面**某个小节的正文，省略参数则读读者所处小节）现由服务端执行器读取 `Article.content`；它与 `read_other_article_section(articleId, heading?)` **不是同一个**（一个读当前页、一个按文章 id 读别篇），命名上不要混。
>
> **2026-09-18 更新**：`search_article_snippets` **已实施**（上表第 2 行）。
>
> **2026-09-19 更新**：`read_other_article_section` **已实施**，并且**把 `lookup_section` 一并覆盖掉了** ——
> 上表原先把「按 slug 读整篇（截断）」与「按 slug + 小节标题取某节全文」列为两个工具，
> 而实现出来的 `read_other_article_section(articleId, heading?)` 已经同时满足两者：给了 `heading` 就是取那一节全文，
> 省略则读第一节并附全文大纲。**因此 `lookup_section` 从计划里去掉**。剩下待做的是 `list_related` 一个。
> 实施细节见 [`13-站内检索RAG实施方案.md`](13-站内检索RAG实施方案.md)。

---

## 6. 核心决策五：轨迹（trace）与审计

| 消费方 | 用轨迹做什么（数据来自事件日志的 `steps` 投影，不再是 `AskStep` 表） |
|---|---|
| 对话气泡旁的时间线 | 展示「第 1 步：检索『架构设计』 → 命中 3 个小节（120ms）」 |
| 后台工作台（`askConsole`） | 单会话执行轨迹回放 |
| 后台审计抽屉（`AskAdminManager`） | 新增「执行轨迹」区块，与消息流水并列 |
| 排查 | 按 `sessionId + stepIndex` 定位失败步的 `errorCode` / 参数 / 结果 |

**原则**：`AskStep` 是**只读的观测面**，任何业务逻辑（额度、模式晋级、上下文组装）都不得依赖它——避免它变成第二个真相源。

---

## 7. 与现有能力的衔接（不得破坏的部分）

| 现有机制 | 衔接要求 |
|---|---|
| `settled` 幂等守卫 | 扩展覆盖 4 种收尾路径，仍保证**绝不重复扣费** |
| 双信号中断 + `upstreamController` 断边 | loop 每一步的 fetch 都要挂同一个 signal；中断时**后续步骤不再发起** |
| 方案 A 结算口径（中断也计费） | 工具步的 token 同样计入；已有的部分照算 |
| `role: 'system'` 第三态 | 已随事件日志重做改写（2026-09-21）：系统提示词是 `system/message` 事件，界面的提示行是 `app/notice` 事件（后者**不进**模型上下文） |
| 会话模式 `free/own/mixed` | 晋级规则不变（只有真实 assistant 回答可晋级） |
| 审计诚实原则 | 时间线必须如实展示失败步，不得把工具失败渲染成「已完成」 |

---

## 8. P1 / P2 范围概要

### P1（Agent 内核）
1. 轨迹存储：~~`AskStep` 表 + 迁移~~ ✅ 已落地（2026-09-16）→ 2026-09-21 改为事件日志的 `step/*` 事件 + 投影
2. 帧协议扩展（`step` / `tool` / `status` 帧 + `delta.channel`）—— ✅ **已落地**（见 [`11`](11-服务端循环.md) §10.4 / §11.6）
3. SSE 解析器重写（支持 `delta.tool_calls` 增量、`finish_reason`），抽成独立模块
4. 工具注册表（定义 + 执行器分离）
5. Agent Loop 状态机 —— ✅ 已落地（`agentLoop.ts` + `loopGuards.ts`；服务端循环已接通，见 [`11`](11-服务端循环.md)）
6. 首批只读工具 —— ✅ 四件套已落地（服务端执行器），**余 `list_related`**；独立计数 / 超限降级均已上线
7. 前端执行轨迹时间线 + 后台轨迹回放 —— ✅ 已落地（2026-09-17）

### P2
- 上下文压缩 / 裁剪 / 剪辑（`surfaceOp: 'replace'` 只留了形状，未实现）；~~prompt cache / `cachedTokens` 恒为 0~~ ✅ 已修（2026-09-14 起按命中价计费，前缀冻结与反缓存清单见 [`05`](05-上下文与成本策略.md) §三）
- 结构化 citation（存 headingId，修「同名小节跳转歧义」）
- HITL 写工具（权限分级 + 二次确认）
- 评测集（golden set）+ 用户级限流
- 工具结果摘要回放（若确有「基于上次检索追问」的需求）

> ⚠️ 轨迹存储（原 `AskStep` 表，现为事件日志）、`AgentStepEvent` 抽象、统一 SSE 解析器均为公共基础能力。
> - 免费路径的额度与前缀策略 → [`免费路径/01-额度与预算模型.md`](免费路径/01-额度与预算模型.md)
> - 服务端循环与三层分工 → [`11-服务端循环.md`](11-服务端循环.md)
> - 现行实现总览 → [`docs-v2/划词问答/总览.md`](../../../docs-v2/划词问答/总览.md)
>
> 本文只描述目标形态，不跟踪状态。

---

## 9. 明确不做的事（防止范围蔓延）

| 不做 | 理由 |
|---|---|
| 引入 LangChain / 独立编排框架 | 手写 loop 更好审计、更可控成本；现有栈已够用 |
| 引入向量库 / embedding | 博客量级用 SQLite 全文检索足够，收益不成比例 |
| 给 `AskMessage.role` 加 `tool` 第四态 | 见 §2.1 / §2.2 |
| ~~让工具结果进入下一轮上下文~~ | **已做（2026-09-21）**：工具结果就是历史里的一条 `tool/result` 事件，不再需要「回放块」这层机制（见 §2.2 的 2026-09-21 注） |
