# 07 会话事件日志：对齐 dsh 重做 Agent 存储

> 返回 [Agent 化专题根索引](index.md) · 前置方案：[`06-会话-surface层与缓存一致性.md`](06-会话-surface层与缓存一致性.md)（surface 层）· 上下文与成本见 [`05-上下文与成本策略.md`](05-上下文与成本策略.md)
>
> **状态**：**✅ 已于 2026-09-21 落地**（施工单 §7.1 的 1~10 步完成，三张旧表已 DROP）· 只剩 §7.1 第 11 步「清浏览器残留」需人工执行 · 本文由 `scripts/check-surface-doc.mjs` 机械门禁（挂在 `pnpm lint`）
> **范围**：存储层与读写路径重写，**自费与免费两路同批**；循环逻辑与 UI 组件尽量不动。
> **与 06 的关系**：本文**已取代** 06 的「三角色分工（surface / `AskMessage` / `AskStep`）」这一条设计（权威归本文 §3.1，原 06 的该条结论已随之退场）；06 的其余结论（write-ahead、`seq` 服务端分配、surface 折叠、工具配对校验）**继续有效**，本文只在它们之上换存储形状。
> **三句话**：① 一个会话一份**只追加的事件日志**是唯一真源，消息历史 / 轨迹 / 气泡 / 用量**全部是它的投影**；② 事件类型**按 dsh 全登记 58 个**，只写「现在有写入方」的 20 个（16 + 上下文压缩 4，2026-11-01），**另外我们自己的扩展类型 2 个**（`app/notice` / `app/turn-blocked` —— `app/notice` 自 2026-11-01 起**有了一处写入方**（`/compact` 被中断时告知已计费），`app/turn-blocked` 仍无，见 §3.2）；③ 将来要加的类型靠**机制**接住（`ignorable` + 注册表 + surface 白名单 + 版本 + 摘要），**不靠预先猜形状**。

---

## 〇、单点定义索引（改这份文档前先看这里）

这份方案里有几件事被多处引用。它们**各自只在一处定义**，其余位置**一律只写指针** —— 要改就改定义处，别在引用处另写一份（历史教训：同一事实写两遍，改一处漏一处，就会长出互相矛盾的两句话）。

| 事实 | **唯一定义处** | 引用处（只写指针，不重述） |
|---|---|---|
| 事件信封的列名与语义、与 dsh 的逐字段映射 | **§3.1** | §2.1、§3.2、§5、§6、§7、§9 |
| dsh 的 58 个类型清单、功能分组、哪 4 个产生模型消息 | **§2.2** | §3.2、§3.3、§4、§6 |
| 我们登记了哪些、哪些**现在有写入方**、其余怎么留接口 | **§3.2** | §3.3、§4、§6、§7 |
| 各事件 `data` 的形状（只写有写入方的 20 个 dsh 类型 + 2 个我们自己的） | **§3.3** | §3.4、§6、§7、§9 |
| 会话元数据（含格式版本号） | **§3.4** | §3.1、§7 |
| 与 dsh 的刻意差异及其理由 | **§3.5** | §2.1、§3.1、§8 |
| 扩展机制五条（`ignorable` / 注册表 / 白名单 / 版本 / 摘要） | **§4** | §3.2、§5、§7、§9 |
| 写入路径（唯一端点、`seq` 分配、幂等、水位、write-ahead） | **§5** | §6、§7、§9 |
| 读取路径（`projectSession` 的输出形状、端点形状不变） | **§6** | §5、§7、§9 |
| 迁移分期与每期验收 | **§7** | §5、§6、§8 |

新增内容前先问一句：**它属于索引里的哪一条？** 属于已有的 → 改定义处；是新的一条 → 先加进本表，再写。

> **这份文档是带门禁的**：`pnpm lint` 会跑 `scripts/check-surface-doc.mjs`（也可单跑 `pnpm check:surface-doc`）。它机械核对：① 文档写出的常量数值与源码一致，源码里不存在的常量名必须登记为「待建」；② 每个 `文件:行号` 引用真实可指；③ 索引表登记的「唯一定义处」正文里确实标了；④ 反方向 —— 正文里标了标记的位置必须登记在索引表里。**报红时先读原文判断是文档错还是判据糙，别靠放宽判据消红。**

---

## 一、要解决的问题

### 1.1 现状：三张表各记一份，四份内容重复

| 表 | 记了什么 | 谁在读 |
|---|---|---|
| `AskSurfaceEvent` | 发给模型的字节（`payload` = 线上消息 JSON）+ 归轮 / 归步 / 诊断标签 | 装配（`src/agent/session/readModels.ts`）、用量环估算（`src/components/ask/conversation/hooks/useContextUsage.ts`） |
| `AskStep` | 每步：状态、工具名与入参、工具结果、思考、每步正文、耗时、错误码、token | 轨迹界面（`/api/ask/sessions/[id]/steps`） |
| `AskMessage` | 每轮：提问、回答、选区三列、模型 / 协议、用量、费用、中断与错误码 | 气泡、引用行、用量徽标、历史列表、后台审计 |

同一份内容被存两遍的地方（**这是漂移的来源**）：

| 内容 | 一处 | 另一处 | 现状口径 |
|---|---|---|---|
| 思考 | `AskStep.reasoningContent` | surface 的 `payload` 里那条 assistant 的 `reasoning_content` | 前者按 16,000 字符截断，后者全量 —— ⚠️ **该截断已于 2026-10-09 删除**（两条内容上限一并移除），两张表也都随事件日志重做消失（本表只作历史对照） |
| 每步正文 | `AskStep.modelContent` | surface 里那条 assistant 的 `content` | 同一句话两处存 |
| 工具入参 | `AskStep.toolArguments`（解析后、截断） | `message.tool_calls[].arguments`（原始串） | 两份，可能不一致 |
| 工具结果 | `AskStep.toolResult` | tool 事件的 `payload.content` | 同文本，截断口径另定 |
| 选区 | surface 的 user 行 `payload.content` 前缀 | `AskMessage.selectionQuote / selectionHeading` | 已定「不得互相推导」，本文沿用 |

### 1.2 五个缺口：不是重复，是**根本没有落点**

| # | 缺口 | 现状证据 | 影响 |
|---|---|---|---|
| A | **重试无痕** | 有同模型重试与 failover，但重试事实不落任何表 | 「这一步为什么慢 / 为什么花了三次」永远查不出来 |
| B | **渲染后的系统提示词不入库** | `buildAskSystemPrompt`（`src/agent/prompt/prompt.ts`）由代码现拼 | 提示词改版后无法回答「当时发的是哪一份」；审计与复现断链 |
| C | **请求不可重建** | 库里没有 tools schema / 思考模式 / 输出上限的快照 | 只能靠重跑猜；「当初为什么这么贵」不可复盘 |
| D | **进行中状态无处表达** | `AskStep.status = 'running'` 靠**原地更新**同一行 | 与「只追加」冲突；日志一旦只追加，就得另找表达 |
| E | **消息来源不可辨** | 人打的提问与循环注入的收尾指令都进 user 行，只靠一个诊断标签区分 | 注入种类一多（额度提示、文章元信息…）就表达不出来 |

### 1.3 结论

三张表并存的**根因**是：我们把「发给模型的字节」这一层（06 引入）只当成一层，而把「界面要的一切」留在另外两张表里 —— 于是每个事实都有两套形状。dsh 的做法是**一份日志装下"当时发生过什么"的完整事实**，界面与装配各自投影。本方案对齐它。事实依据见 §2，形状见 §3，扩展机制见 §4。

---

## 二、dsh 的事实（逐条带出处，不转述）

> 仓库：<https://github.com/deepseek-ai/deepseek-harness>（核对于提交 `ddefc45`）· 随包文档在仓库的 [docs/subsystems](https://github.com/deepseek-ai/deepseek-harness/tree/master/docs/subsystems)；下文提到 dsh 的路径时一律给链接（不是本仓库的文件）。

### 2.1 日志形态

- 每会话一个 **JSONL 文件**：第 1 行是会话元数据，其余每行一条事件。
- 真实样本在仓库里：[snapshots/web/turn-tail-actions/session.v3.jsonl](https://github.com/deepseek-ai/deepseek-harness/blob/master/snapshots/web/turn-tail-actions/session.v3.jsonl)（一次「读工作区 → 调 bash → 回 DONE」的完整会话，22 行）。摘录：

```jsonc
{"type":"session","version":3,"id":"…","createdAt":1788240494963,"cwd":"…","isSeeded":false,"delegationDepth":0,"agentPreset":"standard"}
{"type":"turn/start","data":{"turn":1}}
{"type":"step/start","data":{"turn":1,"step":1}}
{"type":"system/message","data":{"turn":1,"step":1,"message":{…}},"surfaceOp":"append"}
{"type":"user/message","data":{"content":[{"type":"text","text":"…"}],"source":{"kind":"user","rpcId":"…"},"role":"user","id":"…"},"surfaceOp":"append"}
{"type":"request/header","data":{"header":{"config":{"provider":"deepseek-official","model":"deepseek-v4-flash"},"tools":"…"},"reason":"initial"}}
{"type":"tool/call","data":{"turn":1,"step":1,"callId":"call_00_…","name":"bash","arguments":"{\"command\": \"echo alpha\"…}"}}
{"type":"tool/result","data":{"turn":1,"step":1,"message":{…}},"sourceEventSeqs":[14],"surfaceOp":"append"}
{"type":"step/end","data":{"turn":1,"step":1}}
{"type":"turn/end","data":{"turn":1,"reason":{"kind":"completed"}}}
```

  > 样本是快照夹具，把 `seq` / `time` 抹掉了（求可复现）；规范格式里两者必需（[persistence-catalog.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/persistence-catalog.zh.md)）。
- 总纲（[session.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.zh.md) 开头）：`Session` 是一份仅追加的 `SessionEvent` 日志，是完整交互历史的**唯一真源**；**LLM 消息历史从日志派生，从不单独存储**；回放即从同一组事件重新派生。
- 信封字段：`type` / `data` / `seq` / `time` / `surfaceOp` / `sourceEventSeqs` / `ignorable`。

### 2.2 类型词汇与四种 surface

> **唯一定义处**：dsh 的 58 个类型清单、分组、以及「哪 4 个产生模型消息」以本节为准；我们登记了哪些、有没有写入方写在 §3.2（本节只写事实，不写我们的决策）。

- 目录登记（[persistence-catalog.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/persistence-catalog.zh.md)）的持久化事件共 **58 个** —— 它们**就是每条事件信封里 `type` 的取值**（目录自己的定义是 `SessionEventType = keyof SessionEventMap`；目录里 `event:` 是它自己的前缀标签，另有 2 条 header 与 1 条 envelope 根类型不是事件）。⚠️ 它只覆盖**该仓库自己声明**的类型，外部插件可用声明合并继续加 —— 这正是 `ignorable` 存在的理由（§4）。
- 三档合起来就是 `KNOWN_SESSION_EVENT_TYPES` 的 58 个，由 [gen-persistence-catalog.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/scripts/gen-persistence-catalog.ts) 生成、`verify-persistence-catalog` 保新鲜。
- 按 dsh 自己的「档位」分三档，并**逐条给出作用**（`✅` = surface、`▣` = 消息投影、其余 = log-only）：

#### ✅ surface（4）—— 产生模型消息

| type | 作用 |
|---|---|
| `system/message` | 渲染好的系统提示词，surface 第 0 号节点（v3 起从 `request/header.system` 搬来；提示词变了就对第 0 号节点做 `replace`） |
| `user/message` | user 角色的消息：真实提问、注入上下文（`source.kind = 'plugin'`）、运行时快照、steering |
| `assistant/message` | 组装好的 assistant 消息（内容块：reasoning / text / tool-call），内嵌该次 provider 流与 `usage`；取消轮以 `interrupted` 定稿已吐出的前缀；**本轮结论码**放 `errorCode`（六态分类器的码或护栏停止原因，缺省即省略） |
| `tool/result` | 工具结果；内部表示为 **user 角色**的消息（适配器再翻成 wire 的 `role:'tool'`），带失败身份与展示 `meta` |

#### ▣ 消息投影（1）—— 不产生消息，但改变既有节点的可见效果

| type | 作用 |
|---|---|
| `image/offload` | 把选中的输入图片从后续请求里**永久剔除**：不改节点、不改身份、**不携带 `surfaceOp`** —— 靠一个纯解释器改变既有节点的可见效果 |

#### 其余 log-only（53）—— 只记日志，不进模型上下文

| 组（条数） | type | 作用 |
|---|---|---|
| **轮 / 步 / 种子边界**（5） | `turn/start` | 打开第 N 轮（可表达「这一轮没进任何步」） |
| | `turn/end` | 关闭该轮并给出 `TurnEndReason`（答完 / 中断 / …） |
| | `step/start` | 打开一步（= 一次模型调用 + 它请求的工具执行） |
| | `step/end` | 关闭该步（**有 start 无 end = 未跑完**，供崩溃 / 刷新判定） |
| | `session/end-seed` | 构造种子结束；此前的 seq 来自 resume / fork / replay |
| **助手**（1） | `assistant/attempt` | 一次**没有提交 surface 消息**的模型尝试（失败 / 被重试 / 被取消 / 流错误）：内嵌完整 `stream`，`usage` 可选 |
| **工具**（3） | `tool/call` | **执行前的派发记录**：`callId` + **未解析**的原始参数串；与 assistant 消息里的 `tool-call` 块互补，也是崩溃后判定「跑没跑」（有 call 无 result = 结果未知）的依据 |
| | `tool/ptc-dispatch-start` | PTC 程序内子调用**进入分发池**（不含 schema / 描述） |
| | `tool/ptc-dispatch` | 子调用**结算**（父子 call id、工具名、规范化参数、完整渲染后的 `content` / `isError`），与 start 按 `subCallId` 配对；**不进上下文** —— 这正是 PTC 让中间结果不占上下文的关键 |
| **推理与重试**（2） | `llm/retry` | 一次失败请求后**调度**的重试：重试 id、provider、策略键、第几次 / 上限、退避时长、失败详情 |
| | `llm/retry-started` | 退避等待成功之后、**下一次尝试开始之前**的持久转换 |
| **请求与路由**（4） | `request/header` | 下一次请求的**完整信封**快照（config + 适配器默认值 + tools schema）；请求 = 它 + 折叠后的 surface |
| | `request/context` | 该路由的元数据（provider / model / 上下文窗口 / 系统提示词更新模式），变化时才追加 |
| | `model/selection` | **为后续请求请求生效**的完整模型选择（provider / model / reasoningEffort?，即客户端请求的那一份）；永不进派生历史 |
| | `session-log-deepseek/delivery-accepted` | 端点已接受一次到 `throughSeq` 的日志投递（重发水位的落点） |
| **会话状态与策略**（16） | `agent/inbox/spliced` | 待处理消息列表的一次拼接变更（插入 / 删除） |
| | `agent-preset/selected` | 为本会话选择 / 切换 agent preset（决定后续的工具与提示词组合） |
| | `sandbox/mode` | 沙箱模式切换 |
| | `approval/policy` | 审批策略切换（可带 `source: 'delegation'`） |
| | `approval/asked` | 一次审批提问（工具名 + 哪次调用 + 理由） |
| | `approval/decided` | 该审批的结果（与 asked 按 `id` 配对；纯审计） |
| | `permission/preset` | 选定的权限预设（持久化的用户意图） |
| | `plan/mode` | plan 模式是否生效（`{ active }`，最后一个生效） |
| | `todo/write` | 待办整表快照（`{ todos }`，最新覆盖） |
| | `goal/change` | 目标状态变更（create / edit / pause / resume / complete / block） |
| | `schedule/change` | 版本化的定时任务变更 |
| | `subagent/descriptor` | 子代理的持久身份与生命周期模式 |
| | `subagent/catalog` | 直接子代理的完整发现事实 |
| | `subagent/model-selection-policy` | 本会话的委派工具是否暴露子代理模型选择 |
| | `session/title` | 最新标题快照（最新覆盖），带来源（fallback / llm）与被引用消息 |
| | `session/title-llm-request` | 生成标题那次模型请求的记录（让标题调用也可重建） |
| **团队协作**（4） | `team/member` | 成员生命周期整值（只存在于 Lead 会话） |
| | `team/task` | 共享任务整值（只存在于 Lead 会话） |
| | `team/message/queued` | 邮箱入队（投递前） |
| | `team/message/delivered` | 目标会话已记录的持久确认 |
| **上下文压缩**（4） | `compaction/start` | 持锁开始（`turn` 为数字 = 自动轮，`null` = 手动尝试） |
| | `compaction/summary` | 摘要内容 + 输入范围 + 被遮蔽的 seq + 那次摘要调用的事实 |
| | `compaction/end` | 释放锁结束（可带 `error`） |
| | `compaction/prune` | 一次**免模型**裁剪替换的「影子价格」 |
| **子系统与集成**（14） | `hook/invoked` | 钩子调用（`point` / `handlerId` / dialect / matcher） |
| | `hook/result` | 钩子结果（decision / durationMs / exitCode / stderrSummary，按 `handlerId` 配对） |
| | `command/run` | 斜杠命令进入处理（name / args / 来源） |
| | `command/done` | 命令结算（success / error，按 `commandId` 配对） |
| | `feedback/record` | 一条人类评价 |
| | `feedback/message-put` | 针对单条消息的反馈写入（带分类枚举） |
| | `feedback/message-delete` | 该反馈的删除 |
| | `deliverables/presented` | 成功 `present` 结果里的文件（含嵌套调用，按 `callId` 归属） |
| | `workspace/changes` | 一个顶层的改动摘要（摘要本体留在 Host，事件只记 `turn`） |
| | `tool-workflow/run-start` | 顶层工作流记录开始 |
| | `tool-workflow/run-end` | 顶层工作流记录关闭 |
| | `tool-workflow/agent-start` | 一个工作流成员发布 |
| | `tool-workflow/agent-end` | 该成员结算 |
| | `web/deepseek-search-llm-request` | 搜索用的辅助模型请求记录（不含密钥） |

  合计：**4 + 1 + 53 = 58**；其中 log-only 那一档 5 + 1 + 3 + 2 + 4 + 16 + 4 + 4 + 14 = **53** ✔（逐条与 `KNOWN_SESSION_EVENT_TYPES` 一致）。⚠️ **域与档位不一一对应**：`assistant` 域跨两档（`assistant/message` 是 surface、`assistant/attempt` 不是），`tool` 域跨两档（`tool/result` 是 surface，`tool/call` 与两条 `tool/ptc-dispatch*` 不是）。
- **只有 4 种 type 产生模型消息**：`system/message` / `user/message` / `assistant/message` / `tool/result`（统称 surface 类型）。其余全是 log-only。「只有它们能携带 surface 元数据」**由两道防线强制，不靠自觉**：
  - **编译期**：[types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/session/src/types.ts) 里的 `SessionEvent<T>` 对非 surface 分支交叉 `surfaceOp?: never` / `sourceEventSeqs?: never` —— 可选但类型为 `never`，**任何值都赋不进去**；且 dsh 的 tsconfig 开了 `exactOptionalPropertyTypes`，连显式写 `surfaceOp: undefined` 都不合法，**唯一合法状态是「这个键不存在」**。同时 `Session.append()` 的第三个参数是条件剩余元组 `...opts: T extends SurfaceEventType ? [opts: SurfaceIntent<T>] : []` —— surface 类型**必传、漏不掉**，非 surface 类型**多传一个就是参数个数错**。
  - **运行期**：`append` 内部走 `validateSurfaceMetadata` → `surfaceOpOf`（同在 [surface.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/session/src/surface.ts)）。已知 log-only 事件带 `surfaceOp` / `sourceEventSeqs` → 抛 `… is not surface-eligible and cannot carry surfaceOp`；健全性检查另一头也扎着：surface 事件**缺** `surfaceOp` → 抛 `… is surface-eligible and requires a surfaceOp marker`；`replace` 的 `startSeq` / `endSeq` 不得 ≥ 自身 `seq`。绕过 TypeScript（手写 JSON / 插件 JS）同样进不来。
  - **唯一豁免**：**未知**类型 + `ignorable === true` 的事件仍可携带不透明元数据（`surfaceOpOf` 提前返回）。理由是插件自己的事件词汇必须能原样往返，而读者不认识该 type 时它对上下文是惰性的。
  - 另有一条交叉约束：`SurfaceIntent` 里 `assistant/message` 声明 `sourceEventSeqs?: never` —— assistant 消息内嵌 provider stream，禁止引用来源事件。
- ⚠️ **系统提示词的归属有过一次迁移，读旧东西会踩到**：**v2 及更早**它存在仅记日志的 `request/header.system` 字段里；**v3 起它搬进 surface**，成为 `system/message` 事件（会话第 0 号节点，位置在该步首条 `user/message` 之前，提示词变了就对第 0 号节点做 `replace`）。所以今天的 `EpochHeader` 是 `{ config, adapterDefaults?, tools? }` —— **没有 `system`**。旧格式的 `header.system` 只出现在 v2 夹具与迁移代码里（如 `packages/session/session-format-v2-to-v3` 的测试），那不是当前模型；决策记录见 [2026-09-02-system-prompt-as-surface-node.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-09-02-system-prompt-as-surface-node.zh.md)（结论原话：`EpochHeader` 没有 `system` 字段，因此期望该字段的读取方在编译期失败）。
- 每个事件相对当前 surface 的三态由折叠算出：`current` / `shadowed` / `log-only`（[session-query.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session-query.zh.md)）。

### 2.3 消息表示：内容块 + 来源

```jsonc
{"type":"assistant/message","data":{
  "turn":1,"step":1,
  "message":{
    "role":"assistant",
    "content":[                                                   // 中立内容块，顺序 = 产出顺序
      {"type":"reasoning","text":"The user wants me to begin with…"},
      {"type":"text","text":"Reading the workspace now."},
      {"type":"tool-call","id":"call_00_…","name":"bash","arguments":"{…}"}
    ],
    "source":{"kind":"model","provider":"deepseek-official","model":"deepseek-v4-flash"},
    "id":"…"
  },
  "usage":{"inputTokens":7788,"outputTokens":109,"totalTokens":7897,"cacheReadTokens":0,"reasoningTokens":42},
  "stream":[ …紧凑的带时间流… ]
},"surfaceOp":"append"}
```

- 内部用**中立内容块**（`text` / `reasoning` / `image` / `file` / `tool-call` / `tool-result`），厂商线格式由适配器现翻：[serialize.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-deepseek/src/protocols/chat-completions/serialize.ts) 把 reasoning 块翻成 `reasoning_content`，并**在每一个带思考的轮**回传（理由见 [llm-deepseek/README.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-deepseek/README.zh.md) 与 [2026-08-19-deepseek-reasoning-passback-every-turn.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/archived/bug-fix/2026-08-19-deepseek-reasoning-passback-every-turn.md)）。⚠️ **我们刻意不走这条**：不回传思考块（理由与已知风险见 §九 第 5 条）。
- 工具是**两个事件**：`tool/call`（仅日志：`callId` + 原始参数串）与 `tool/result`（surface：模型可见结果 + `error{name,code,reason}` **在模型内容之外** + `meta` 工具私有展示数据）。文档原话：持久日志能在回放时**复现一模一样的卡片**。
- **两种"不是人打的"消息要分清**：① **运行上下文注入**（运行时快照、收尾指令等）**不是新事件类型**，就是 `user/message` + `source.kind = 'plugin'`（样本里第 3 条 `user/message` 就是运行上下文注入，带 `form:'snapshot'` 与 `sections`）；② **系统提示词**是**独立类型 `system/message`**（surface 第 0 号节点，见 §2.2），不走 `user/message`。
- **`source` 是每条消息的必填字段，`kind` 是它的判别字段** —— 它回答「**这条消息是谁产的**」（[message.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm/src/message.ts) 里 `Message { readonly source: MessageSource }`，无 `?`）。core 只定义 **4 个 `kind`**：`user`（真人提问）/ `plugin`（程序注入，带 `plugin: string`）/ `model`（模型产出）/ `tool`（工具结果，带 `callId`，由 user 角色承载）；`MessageSourceMap` 是**合并可扩展**的求和类型，插件加自己的 `kind`，所以消费方必须 `switch` 已知项并在 `default` 放行。
- **两轴独立**（dsh 原话：`kind` 回答 *who produced this*、`form` 回答 *what kind of thing it is*，两轴**故意独立** —— 多个生产方共用一个 `form`，一个生产方在一个会话里也可能产出多个 `form`）。`form` 只出现在带上下文的 source 上，6 个取值：`instructions`（从工作区文件读出的、模型应遵守的指令）/ `catalog`（本会话可用项目的目录，会变更重发）/ `snapshot`（+ `sections[]`，当前状态，同生产方后一条覆盖前一条）/ `notice`（+ `summary`，≤120 字符 = `CONTEXT_SUMMARY_MAX_CHARS`，一次性发生的事，覆盖不了任何东西）/ `relay`（另一个 agent 发来的消息）/ `recall`（从别的会话日志里捞出来的材料）。它是**判别式的**：选了 `snapshot` 就必须给 `sections`，选了 `notice` 就必须给 `summary`，不能只挑名字不给字段；**缺 `form` 是合法默认值**（按不透明内容展示）。
- `form` 的词汇表**是语义的、永远不是视觉的**（原文：a value states that the content is a file's instructions or a catalog of available items，颜色 / 图标 / 排序 / 默认折叠都是消费方的事，**不许**进这个 union）—— 也就是「上下文长什么样」由我们这边决定，dsh 只声明它是什么。
- **已登记的 `kind` 共 15 个**（[payload.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-format-v2-to-v3/src/payload.ts) 的 `SOURCE_KINDS`）：core 4 个 + 扩展 11 个 —— `agent-instructions` / `session-reference` / `team-message` / `goal` / `skill-invocation` / `skill-catalog` / `coordinator` / `subagent-report` / `subagent-settled` / `webhook` / `agent-message`。真实的合并例子是 `skill` 包（[skill/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill/src/index.ts) 往 `MessageSourceMap` 里合 `SkillInvocationSource` = `kind:'skill-invocation'` + `name` + `form:'instructions'`）。
- ⚠️ **未知 `kind` 不是异常，是常态**：ui-chat 的 `contextProducer()` 对 `plugin` 取 `plugin` 字段、对 `skill-invocation` 取 `name`、其余全走 `default`（注释原话 "MessageSourceMap is merge-extensible; keep an unknown producer"，测试里专门拿 `{kind:'future'}` 验这条）。**我们这边的 UI 与装配同理：不许写死 4 个分支。**

### 2.4 落盘时机与恢复

- [session-checkpoint-policy/README.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-checkpoint-policy/README.zh.md)：在三个屏障强制 flush —— **模型请求构造前**、**顶层工具正文运行前**（外部副作用之前）、**下一步开始前**；失败即阻止（fail-closed）。
- 崩溃后**不修日志**：只丢弃撕裂的物理尾部；由 resume 计算「未闭合的步 / 轮」并追加合成事件（[persistence.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/persistence.zh.md)）。
- 未知事件：必须带 `ignorable: true` 才允许跳过，否则读方**必须拒绝重建整个会话**（宁可拒，不静默丢）。

### 2.5 体积：遮蔽不删行、全文外置

- 压缩（[compaction.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/compaction.zh.md)）：`compaction/start|summary|end` 是仅日志事件，替换本身是**一条带 `surfaceOp:{op:'replace',startSeq,endSeq}` 的节点**，它必须引用全部被遮蔽的节点。
- 外置（[spill.zh.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/spill.zh.md)）：超限文本原样写入外部私有目录，返回**不透明 locator**；日志里留预览。存不下就退回内联，绝不把成功调用变成错误。
- 工具结果剪枝：`compaction-tool-result-pruner` 做 head/middle/tail 剪枝，并挂一条影子计价事件。

---

## 三、目标形状

### 3.1 事件信封（表结构）

> **唯一定义处**：本节是事件信封信封列名与语义的唯一权威，也是「与 dsh 逐字段映射」的唯一权威；其余章节只写指针。

```prisma
model AskSessionEvent {
  id              String   @id                    // 写入方生成 UUID：远程可重投的幂等键（理由见 §3.5）
  sessionId       String
  seq             Int                             // 服务端在事务里分配 max(seq)+1，连号
  time            DateTime                        // 事件真实发生时刻（写入方给，服务端不覆盖）
  type            String                          // 取值见 §3.2
  data            String                          // 事件内容（JSON，形状见 §3.3）
  surfaceOp       Json?                           // 并入语义（JSON 对象）：{op:'append'} | {op:'replace',startSeq,endSeq}；**仅 §2.2 那 4 类 surface 行有值**，其余 13 类必须 null（可空且**无默认值**，理由见下）；形状与校验唯一处 `src/agent/events/surfaceOpColumn.ts`
  sourceEventSeqs String?                         // 引用 / 遮蔽的 seq 列表（JSON 数组）；同样**仅 surface 行有值**，其余必须 null
  ignorable       Boolean  @default(false)        // 未知类型能否安全跳过
  turn            Int?                            // 轮坐标（分组、查询）；**派生列**：服务端从 data 解析写入，写入方不得独立填
  step            Int?                            // 步坐标（一次模型调用的序号；工具执行不占步号）；同上，派生列
  createdAt       DateTime @default(now())        // 服务端收到时刻（与 time 并存）
  @@unique([sessionId, seq])
  @@index([sessionId, turn, step])
}
```

与 dsh 的逐字段映射（对齐 / 刻意不同，理由见 §3.5）：

| dsh 事件字段 | 本文 | 说明 |
|---|---|---|
| `type` / `seq` / `time` / `data` / `surfaceOp` / `sourceEventSeqs` / `ignorable` | 同名同义 | 完全对齐 |
| （无） | `id` | **刻意多**：写入方是远程浏览器、需要幂等键 |
| （无） | `createdAt` | **刻意多**：服务端收到时刻，排查乱序 / 迟到 |
| （无） | `sessionId` | dsh 的会话身份在文件名 / header 里 |
| `data.turn` / `data.step` | `turn` / `step` 列 | **派生列**：提列只因 SQLite 不便在 JSON 内部建索引；**`data` 是唯一真源** —— 服务端在写入事务里从 `data` 解析后填，写入方不得独立填（与 06 的 `shadowSpanStart/End` 同一套纪律：两处都能写，就会长出互相矛盾的行） |
| header 段的 `version` | `AskSession.eventFormatVersion`（§3.4） | 每会话一份；dsh 的 header 同样不进事件流 |

**四条存储层规则**（上面那张表里看不出来，写入端点与迁移都必须照办）：

1. **`surfaceOp` / `sourceEventSeqs` 可空、无默认值**：只有 §2.2 那 4 类 surface 行有值；其余 log-only 行（12 类 dsh 类型 + `app/notice`，共 13 类）**必须写 null**。原先的 `@default("append")` 会让**每一行**都自动带上 surface 元数据，等于把 §2.2 的不变式（非 surface 事件不得携带 surface 元数据）直接废掉 —— 那条不变式在 dsh 是编译期 + 运行期双重强制，在我们这里对应的就是「**可空无默认** + 写入端点按 §4 白名单强制」。
2. **列名统一 `sourceEventSeqs`**（对齐 dsh）。06 已实现的 `AskSurfaceEvent` 里它叫 `shadowedSeqs`：**同一件事只许一个名字** —— 改形态时同步改名，不允许留别名，也不允许两列并存。
3. **`turn` / `step` 是派生列**（见映射表那行）：服务端在分配 `seq` 的同一个事务里从 `data` 解析填入；两者不一致的行**整条丢弃**（与写入端点「任何不合法即整条丢弃」同口径），不静默采信其中一个。`data` 本身不带坐标的 4 类会话级事件（`request/header`、`request/context`、`model/selection`、`session/title`；`app/notice` 同理）两列一律 null —— 于是「列 = 从 `data` 派生」对**全部有写入方的类型**没有例外。
4. **位置 ≠ `seq` 数值**：文档说 `system/message` 是「surface 第 0 号节点」，用的是**位置**语言（dsh 的 `seq` 从 0 起、我们的 `seq` 从 1 起，同一件事两种数法）。`replace` 的端点**一律按 `sourceEventSeqs` 列表解析，不许拿位置去比 `seq`** —— 06 已实现的 `shadowSpanStart/End` 只作诊断、装配不读，正是这条的落地。

相对 06 的 `AskSurfaceEvent` **去掉**的列：`role`（进 `data.message.role`）、`sourceKind`（换成 `type` + 非模型字段）、`userMessageId`（分组由 `turn` 取代）、`shadowSpanStart` / `shadowSpanEnd`（区间只作诊断，需要时从 `sourceEventSeqs` 现算）。

### 3.2 我们的登记决策（写哪 20 个 + 2 个自己的、其余怎么留）

> **唯一定义处**：本节是「我们登记了哪些类型、哪些**现在有写入方**、其余怎么留接口」的唯一权威。⚠️ **类型名与分组不在这里重列** —— 一律读 §2.2（那节是事实，本节是决策）。

**登记为「现在就写」的 20 个**（P1 期 16 个 + 2026-11-01 压缩落地 4 个；类型名与分组见 §2.2）。

> ⚠️ **其中 13～16 至今没有写入方**（`request/header`、`request/context`、`model/selection`、`session/title`
> 全仓**零写点**，只有类型声明与读侧；`session/title` 甚至只在投影里被读）。别在别处声称它们已经在写 ——
> 「声明了类型」不等于「有机制」。10～12 于 **2026-09-27 落地**（见下表行内标注），此前同样只有声明。

| # | type | 是否 surface | 对应我们已有的什么 |
|---|---|---|---|
| 1 | `turn/start` | 否 | 一轮开始（表达「这一轮没进任何步」） |
| 2 | `turn/end` | 否 | `conclude(reason)`：答完 / 步数用尽 / 中断 / 出错 |
| 3 | `step/start` | 否 | 一次**模型调用**开始（一步 = 一次模型调用 + 它触发的全部工具执行；**工具执行不占步号**，2026-09-27 与 dsh 对齐） |
| 4 | `step/end` | 否 | 这一步**最后一条**（此刻它的事实已经齐：回答、每次调用与结果）。**有 start 没 end = 这步没跑完**，供刷新与崩溃判断 |
| 5 | `system/message` | **是** | 渲染后的系统提示词（**已落地**：提示词变了才追写一条；§1.2 缺口 B 是落地前的那份诊断） |
| 6 | `user/message` | **是** | 提问 + 运行上下文注入（靠 `source.kind` 区分） |
| 7 | `assistant/message` | **是** | 模型产出（思考 / 正文 / 工具调用块 + 用量） |
| 8 | `tool/call` | 否 | **执行前的派发记录**（`callId` + 原始参数串）；与 assistant 消息里的 `tool-call` 块互补，也是崩溃后判定「这次调用跑没跑」的依据。坐标 = **发起它的那次模型调用**（工具不占步号），因此它排在所属步的 `assistant/message` 之后、该步的 `step/end` 之前 |
| 9 | `tool/result` | **是** | 工具结果（模型可见内容 + 失败身份 + 展示元数据）。⚠️ 失败分类码（`section_not_found` / `tool_unknown`…）落在 `error.code` 上 —— 工具执行不再有自己的 `step/end`，那是它此前的唯一去处 |
| 10 | `assistant/call-failed` | 否 | 一次**没能正常结算**的上游调用（失败 / 被重试 / 被取消；上游吐过正文才断的 `partial` 也记，那半截正文照常归档成 `assistant/message`）。✅ **已落地（2026-09-27；原名 `assistant/attempt`，2026-10-17 改名**：主语放到「调用」上）；⚠️ 载荷比 dsh 窄，只有 `{reason, retried?}`（**不内嵌 stream**）：`reason` 是摊平后的真实原因（`UPSTREAM_ERROR_CLASSES` + `user_cancelled`），`retried: true` 表示紧接还有一次尝试 —— 2026-10-17 把原 `{outcome, errorCode, errorName}` 拆成这两维（旧 `outcome` 混了「原因」与「后续」） |
| 11 | `llm/retry` | 否 | 一次重试的记账（次数、原因）。✅ **已落地（2026-09-27）**：驱动 `onRetry` 里写，`reason` 带失败类别与退避毫秒 |
| 12 | `llm/retry-started` | 否 | 开始一次尝试（与上一条配对，便于算退避与总耗时）。✅ **已落地（2026-09-27）**：驱动在**整次 `callModel` 里第 2 次及以后**的尝试真正开始时写 —— 判据是「这次调用是不是第一次尝试」，**不是** `attempt` 字段（它按通道从 1 数，换通道后回到 1，那条也要记；2026-10-17 修正） |
| 13 | `request/header` | 否 | 请求信封：模型 / 模式 / tools schema 快照（见 §1.2 缺口 C）。⚠️ **至今没有写入方**（只登记了类型） |
| 14 | `request/context` | 否 | 路由上下文：上下文窗口、提示词更新模式。⚠️ **至今没有写入方**（读侧在 `session/readModels.ts` 用过它） |
| 15 | `model/selection` | 否 | 本轮实际用的模型与 failover 切换。⚠️ **至今没有写入方** —— 今天 failover 的痕迹只在 `llm/retry`（`reason` 里带 `switch_model`）与 `step/end.model` 上 |
| 16 | `session/title` | 否 | 会话标题（现在只在会话行上）。⚠️ **至今没有写入方**（只有投影在读） |
| 17 | `compaction/start` | 否 | 摘要事务开始（审计）。`step: null` —— 摘要不开步，而 surface 行的 `step` 必须是非负整数 ⇒ 审计行不能借 `step: 0`。**2026-11-01 落地** |
| 18 | `compaction/summary` | 否 | 摘要审计：被遮蔽的 seq 集合 + 规模 + **那次调用的用量** + 失败码 / 截断标记。⚠️ **摘要正文不在这行**：它是另一条带 `surfaceOp:{op:'replace'}` 的 `user/message`（`plugin:'compaction'`） |
| 19 | `compaction/end` | 否 | 事务收口：成功带 `shadowedCount`；失败带 `errorCode` + 上游判别证据（`finishReason` / `outputTokens` / `reasoningTokens`）；中断带 `aborted: true` |
| 20 | `compaction/prune` | 否 | 一次**免模型**裁剪的「影子价格」（被替换的 `tool/result` seq + token 数）；替换行本身是带 `surfaceOp` 的 `tool/result` |

**其余 38 个：登记、但不写 `data` 形状**（理由见 §4。按 §2.2 的分组归并 —— 该节负责类型名与作用，本节只负责「将来谁写它」）：

| §2.2 的分组（剩余个数） | 将来什么功能会用到 | 现在留什么 |
|---|---|---|
| 会话状态与策略（15） | 若给 agent「改文件 / 跑命令」的能力（审批 / 权限 / 沙箱），若做 todo / 计划模式 / 长期目标 / 中途投喂 / agent 预设 / 子代理 / 标题调用留痕 | 类型名 |
| 子系统与集成（14） | 若做插件钩子、斜杠命令、消息反馈、交付物、工作区监听、工作流、官方检索 | 类型名 |
| 团队协作（4） | 若做多 agent 协作 | 类型名 |
| 工具（2） | 编程式工具调用（`tool/ptc-dispatch*`，需 PTC 运行时） | 类型名 |
| **▣ 消息投影（1）** | 若加图片输入：把历史图片从后续请求里剔除以省 token | 类型名；「投影」这一档位已按 dsh 的 `MESSAGE_PROJECTION_EVENT_TYPES` 形式留出（§4） |
| 请求与路由（1） | 向官方上传日志的交付水位 | **不落类型**：它在我们这里对应的是**客户端 write-ahead 水位**（§5），那是状态不是事件 |
| 轮 / 步 / 种子边界（1） | **已定不做**：老会话导入（本地数据可弃，直接清库，见 §十 第 4 条） | 类型名（`session/end-seed`）。按 §4 的规矩写明「为什么没有可检查项」：**没有老会话导入，就没有它的写入方** |

> 合计 15 + 14 + 4 + 2 + 1 + 1 + 1 = **38** ✔ 与「58 − 20」对得上。**上下文压缩（4）**已于 2026-11-01 移入上面的写作方表。**轮 / 步边界**（4）、**助手**（1）、**推理与重试**（2）共 7 个已全部有写入方，不在此表；种子边界那 1 条（`session/end-seed`）因「不做老会话导入」只剩登记。

**我们自己的扩展类型（不在 dsh 的 58 里，另计 2 个）**：

| # | type | 是否 surface | 谁写它 |
|---|---|---|---|
| 1 | `app/notice` | 否 | 界面上的 system 提示行（「⚠️ 提示：免费额度已用完」这类）。`ignorable: true` —— 它只影响展示，丢了不会让重建出错。**2026-11-01 起第一处写入方**：`/compact` 被用户中断时写一句「已中断压缩，本次调用已计入额度（N tokens）」（`LoopDriver.recordNotice`） |
| 2 | `app/turn-blocked` | 否 | **一轮在开轮批次就没开起来**（没有 `turn/start`、没有提问）：开轮批次的三个非确认出口（瞬时失败 → fail-closed / 体积类确定性拒绝 / 用户已停止）各写一条，`reason` 三档与出口一一对应、`errorCode` 带体积类细码。**2026-09-30 增**。`ignorable: true`（纯记账行：读侧按 `reason` 拼措辞，见 §3.3） |

> **计数口径**：dsh 的 58 = **20 有写入方 + 38 登记**；**另有我们自己的 2 个**（`app/notice` / `app/turn-blocked`）—— ⚠️ **2026-11-01 核**：`app/notice` 已有写入方（压缩中断，见上表），`app/turn-blocked` 仍零调用方（写作方留给第二期，P0-7 已撤项）。⚠️ 我们自己的类型一律用 **`app/` 命名空间**（dsh 的 58 里没有这个域），免得将来 dsh 新增同名类型时撞车 —— 规矩写在 §4 第 6 条。

### 3.3 各事件 `data` 的形状

> **唯一定义处**：本节是 `data` JSON 形状的唯一权威（只定义有写入方的 20 个 dsh 类型 **+ 2 个我们自己的（`app/notice` / `app/turn-blocked`）**；其余类型等有写入方时再定）。

**内容块（`message.content` 的元素）**：`text{text}` / `reasoning{text}` / `tool-call{id,name,arguments}` / `tool-result{toolCallId,content,isError?}`。集合**可扩展**，`image` / `file` 留位（现在没有多模态输入）。

**消息来源（`message.source`）**：`{kind:'user', rpcId?}` / `{kind:'plugin', plugin, form?, summary?, sections?}`（系统注入） / `{kind:'model', provider, model}` / `{kind:'tool', callId}`。

两条**义务**（形状与约束照抄 dsh，依据见 §2.3）：

1. **未知 `kind` 必须容忍**：消费方（装配与 UI）一律 `switch` 已知项 + `default` 兜底，**不许写死上面这 4 个** —— dsh 的词汇表是合并可扩展的，已登记就 15 个。
2. **`form` 的判别式约束照抄**：选了 `snapshot` 就必须带 `sections`，选了 `notice` 就必须带 `summary`（一句话账目，≤120 字符）；**只挑名字不给字段是非法形状**。缺 `form` 合法（按不透明内容展示）。

**形状约定：缺省即省略。** 可选字段在没有值时**不出现** —— 不写 `null`、不写 `false`（与 dsh 的 `interrupted?: true`、`error?:`、`meta?:` 一致）。判定一律用「**键在不在**」（`'error' in data`），**不许拿 `=== null` 当判据**：两套编码混用，会让「没失败」的行被当成失败处理。

**坐标 `step` 的口径**：`0` = 本轮开步之前。开轮批的行（`system/message`、选区块、提问）不由任何一步产生，一律用 `0`；步号从 `1` 起，只有某一步跑出来的行（`assistant/message` / `tool/*` / `llm/*`）才记该步号。轮号的 `0` 是写入器的占位值，落库前必被换成真实轮号（`TURN_NUMBER_PENDING`）。

**提示词因此只有 `(turn, 0)` 这一种坐标**：它每轮**装配一次**（`buildChatMessages` → 开轮事务，都在发上游之前），工具表与会话常量在轮内不变 ⇒ 变化只可能落在两轮之间。轮内改提示词需要新的写入时机（当前不存在），且会让请求前缀整体失效。

```jsonc
// 产生消息的四类（surface）
{
  "type": "system/message",
  "data": {
    "turn": 1,
    "step": 0,
    "message": {
      "role": "system",
      "content": [
        { "type": "text", "text": "…渲染后的系统提示词…" }
      ],
      "source": {
        "kind": "plugin",
        "plugin": "ask-system-prompt"
      },
      "id": "…"
    }
  }
}

// user/message — 用户消息
{
  "type": "user/message",
  "data": {
    "turn": 1,
    "step": 0,
    "message": {
      "role": "user",
      "content": [
        { "type": "text", "text": "…（含选区块的完整文本）" }
      ],
      "source": {
        "kind": "user"
        /* 注入场景则为:
           {"kind":"plugin","plugin":"agent-loop","form":"notice","summary":"注入收尾指令"}
        */
      },
      "id": "…"
    },
    "selection": {
      "quote": "…",
      "heading": "…",
      "excerpt": null
    }
  }
}

// assistant/message — 模型回复
{
  "type": "assistant/message",
  "data": {
    "turn": 1,
    "step": 1,
    "message": {
      "role": "assistant",
      "content": [
        { "type": "reasoning", "text": "…" },
        { "type": "text", "text": "…" },
        { "type": "tool-call", "id": "…", "name": "…", "arguments": "…" }
      ],
      "source": {
        "kind": "model",
        "provider": "…",
        "model": "…"
      },
      "id": "…"
    },
    "usage": {
      "inputTokens": 0,
      "outputTokens": 0,
      "totalTokens": 0,
      "cacheReadTokens": 0,
      "reasoningTokens": 0,
      // estimated 仅在「用量是估算值」时出现（上游没给权威 usage）—— 缺省即省略。
      // 少了它，详情页与后台会把估算值当权威价展示（既有 AskMessage.estimated 就是为此存在）
      "estimated": true
    },
    // usage 字段名对齐 dsh（cacheReadTokens，不是既有代码里的 cachedTokens）；
    // 界面读的 AskMessage.cachedTokens 由投影层改名，前端不改。
    // interrupted 仅在「本轮被中断」时出现（值 true）—— 缺省即省略，不写 false。
  }
}

// tool/result — 工具执行结果
{
  "type": "tool/result",
  "data": {
    "turn": 1,
    "step": 1,
    "message": {
      "role": "user",
      "content": [
        {
          "type": "tool-result",
          "toolCallId": "…",
          "content": [
            { "type": "text", "text": "…" }
          ],
          "isError": false
        }
      ],
      "source": {
        "kind": "tool",
        "callId": "…"
      },
      "id": "…"
    }
  }
}
// error：失败时才有（{name, code, reason} 对象，在模型内容之外）；meta：工具自有展示数据（回放重建卡片）。
// 两者都**缺省即省略**：没有就不出现，不写 null。
// ⚠️ role 是 **user**：这是 dsh 的中立表示（工具结果 = user 角色消息 + `tool-result` 块），
//    发给模型时才由适配器翻成 wire 的 `{role:'tool', tool_call_id}` —— `data` 里**不许存 wire 形态**（§2.2 · §2.3）。

//Log 日志事件（仅记录，不送模型）
// Turn 生命周期
{ "type": "turn/start", "data": { "turn": 1 } }
{ "type": "turn/end",   "data": { "turn": 1, "reason": { "kind": "completed | max_steps | aborted | error" } } }

// Step 生命周期
{
  "type": "step/start",
  "data": { "turn": 1, "step": 1 }
}

{
  "type": "step/end",
  "data": {
    "turn": 1,
    "step": 1,
    "status": "ok | error | aborted",
    "errorCode": null
  }
}

// 起止时刻不在这里：本行的 `time` 列 = 结束时刻，`step/start` 行的 `time` 列 = 开始时刻，
// 步耗时 = 两者相减（写入侧两处用的是同一个变量，过去在 data 里另存一份，2026-11-04 删除）

// 工具调用
{
  "type": "tool/call",
  "data": {
    "turn": 1,
    "step": 1,
    "callId": "…",
    "name": "…",
    "arguments": "{…原始串…}"
  }
}

// 模型调用失败 / 重试
{
  "type": "assistant/call-failed",
  "data": {
    "turn": 1,
    "step": 1,
    "reason": "timeout | rate_limited | auth_failed | server_error | context_overflow | transport_error | channel_unavailable | insufficient_quota | unknown | user_cancelled",
    "retried": true   // 还有下一次（紧接一条 llm/retry）；终局时省略这个键
  }
}

{ "type": "llm/retry",         "data": { "turn": 1, "step": 1, "attempt": 2, "reason": "rate_limited" } }

{ "type": "llm/retry-started", "data": { "turn": 1, "step": 1, "attempt": 2 } }

// 请求上下文
{
  "type": "request/header",
  "data": {
    "provider": "…",
    "model": "…",
    "thinking": true,
    "maxTokens": 32768,
    "tools": [ "…schema…" ]
  }
}

{
  "type": "request/context",
  "data": { "provider": "…", "model": "…", "contextWindow": 1000000 }
}

// 模型选择 / 会话
{
  "type": "model/selection",
  "data": { "provider": "…", "model": "…", "failoverFrom": null }
}

{
  "type": "session/title",
  "data": { "title": "…", "source": { "kind": "fallback | llm" } }
}

// 上下文压缩（log-only 四类；写入侧见「14-上下文压缩方案.md」§四，这里只定形状）
{
  "type": "compaction/start",
  "data": { "turn": 4, "step": null, "triggerRatio": 0.65 }
}

{
  "type": "compaction/summary",
  "data": {
    "turn": 4,
    "step": null,
    "startSeq": 3,
    "endSeq": 41,
    "shadowedSeqs": [3, 4, 6, 8],
    "summarizedTurns": 3,
    "summarizedMessages": 17,
    "shadowedTokenCount": 1870,
    "summaryUsage": {
      "model": "…",
      "inputTokens": 2594,
      "outputTokens": 5317,
      "cacheReadTokens": 0,
      "reasoningTokens": 3268,   // 其中的思考 token（推理模型才 > 0）
      "estimated": true          // 上游没给权威 usage 时才出现
    },
    "errorCode": "channel_error | timeout | empty_summary | nothing_to_compact | null",
    "truncated": true            // 输出被 max_tokens 截断；缺省即省略
  }
  // ⚠️ 本行**不含摘要正文**：正文是另一条 `user/message`（`plugin:'compaction'`）+
  //    `surfaceOp:{op:'replace',startSeq,endSeq}` + `sourceEventSeqs`（§3.1）
}

{
  "type": "compaction/end",
  "data": {
    "turn": 4,
    "step": null,
    "shadowedCount": 17,
    "errorCode": "empty_summary",
    "finishReason": "length",    // ↓ 失败/中断时的判别证据与已花用量，缺省即省略
    "summaryUsage": {
      "model": "…",
      "inputTokens": 2594,
      "outputTokens": 2050,
      "cacheReadTokens": 0,
      "reasoningTokens": 2050,
      "estimated": true
    }
  }
  // 成功时 `errorCode: null` 且这两项都不出现（用量在 `compaction/summary` 上）；
  // 中断时是 `{ "aborted": true, "errorCode": "aborted", "summaryUsage": … }`。
  // `summaryUsage` 出现即意味着**这次尝试结算过**（上游确实产出过东西）；一个 token 都没吐则没有它。
  // 为什么记判别证据：2026-11-01 那次「压缩失败」只有 `empty_summary` 一个码，
  // 判别（推理模型把 max_tokens 全烧在思考上）只能靠真机复现。
}

{
  "type": "compaction/prune",
  "data": {
    "turn": 4,
    "step": 2,                                 // 工具结果所属的步（裁剪不占新步）
    "shadowedRange": { "start": 24, "end": 24 },
    "shadowedSeqs": [24],
    "shadowedTokenCount": 1200
  }
  // 替换行本身是**表面行**：`tool/result` + `surfaceOp:{op:'replace'}`
}

// session/end-seed 不写：不做老会话导入（§3.2），形状留到它有写入方时再定

// 我们自己的扩展类型（不在 dsh 的 58 里，见 §3.2 / §4 第 6 条）
{
  "type": "app/notice",
  "data": { "text": "⚠️ **提示**：免费额度已用完，请稍后再试" }
  // 纯展示文本（含前缀与 markdown，界面直接用）；**绝不进模型上下文** —— 它没有 surfaceOp
}

{
  "type": "app/turn-blocked",
  "data": {
    "turn": 7,
    "reason": "surface_unavailable | surface_rejected | user_aborted",
    "errorCode": "surface_payload_too_large"
  }
  // 一轮在开轮批次就没开起来时的**记账行**（三档 reason 与写入侧三个非确认出口一一对应）。
  // 只存**码**不存文案：措辞是展示层的决定（`TURN_BLOCKED_MESSAGE` 按 reason 拼，与 app/notice
  // 共用同一根前缀）；`errorCode` 缺省即省略。`turn` 同时是派生列的来源（§3.1 规则 3 无例外），
  // 所以排查时能按轮取到行。**绝不进模型上下文**（没有 surfaceOp，也不参与装配）
}
```

> ⚠️ **2026-10-12（M3 / P0-14）**：样例里的 `surface_payload_too_large` 属**写入侧体积拒绝码**，
> 随批量归档端点一并删除（`SURFACE_REJECT_CODE` 已不在代码里）。`app/turn-blocked` 的类型、
> `reason` 三档与 `errorCode` 的形状**不变**，只是今天不会再产出那两个体积码。
> ⚠️ **2026-10-15 续**：这三个出口**今天一个都不写**了 —— 自费路径删掉之后 `buildTurnBlockedEvent`
> 零调用方（免费侧「这一轮没开起来」现在表达为客户端气泡的失败态）。写作方与 P0-7 一起留给第二期。

**两条硬约定**（与 06 的纪律同源）：① `data` 里 **`message` 那份绝不截断**（它是**重建请求**的输入 —— 字节由适配器在请求时生成，见 §3.5「只保证语义等价，不保证字节等价」）；② 展示用的截断只发生在渲染时，不发生在存储时。

### 3.4 会话元数据

> **唯一定义处**：本节是「哪些元数据不进事件流」的唯一权威。

`AskSession` 保留并新增一列：

| 字段 | 说明 |
|---|---|
| `eventFormatVersion Int` | **新增**：事件格式版本。新增类型**不**升版本；改已有类型的 `data` 语义才升版本 + 写迁移（§4） |
| （现有）`id` / `userId` / `articleId` / `title` / 所有权 / 时间戳 | 保留 |

dsh 的 header 里我们没有对应概念的：`cwd`、`parentSession`（fork 谱系）、`delegationDepth`（子 agent 深度）、`agentPreset`（会话的 agent 组合）、`isSeeded` → 我们没有这些域（见 §3.5）。

### 3.5 与 dsh 的刻意差异

> **唯一定义处**：本节是「我们与 dsh 不一致之处及其理由」的唯一权威；其余章节不重述差异。

| 差异 | 理由 |
|---|---|
| 多一列 `id`（写入方 UUID） | 我们的写入方是**远程浏览器**（离线补投、重试），必须有幂等键；dsh 是本地单写者文件，位置即身份 |
| 多一列 `createdAt` | 远程写入会乱序 / 迟到，需要「服务端收到时刻」与「真实发生时刻」并存 |
| `turn` / `step` 提为列 | 我们要按轮分组、按步排序（SQLite 不便在 JSON 内部建索引）；dsh 顺序读，不需要索引 |
| `user/message` 的 `data` 也带 `turn` / `step` | dsh 不带（它靠外层 `turn/start` 定位）。我们带，是为了让「`turn`/`step` 列从 `data` 派生」这条规则**没有例外** —— 有例外的派生规则迟早会被实现成两个分支 |
| `user/message` 的 `data` 套了一层 `message` | dsh 的 `user/message` 的 `data` **就是**那条消息（`{content,id,role,source}`）—— 它在 dsh 里除消息外没有任何别的字段，所以没有分层的必要。我们的 `user/message` 有额外字段：`turn`/`step`（为让派生规则无例外而带）+ `selection`（选区引用，我们独有的**非模型字段**，绝不能混进发给模型的消息里）。既然它已经不可能是「裸消息」，套一层反而更一致：**装配路径统一读 `data.message`，非模型字段统一留在 `message` 外面**。⚠️ 读到 dsh 样本时**不要**把这一层删掉 |
| **不做** `stream`（逐片带时间流） | 代价是刷新后无法重算分片时间 / 吞吐；我们只留 `latencyMs`（首字耗时）。**这是有意的省略，写在这里备查** |
| **只保证语义等价，不保证字节等价** | 我们存的是**中立形态**（`tool-result` 是 user 角色消息 + `tool-result` 块，§3.3），wire 由适配器在请求时生成；适配器一改版（换协议、改思考回传策略），重放出的字节就与当初发出的不同。dsh 靠 `stream` 原文 + 信封里的 `adapterDefaults` 补足这一环，而上面那条「不做 `stream`」意味着我们不补 —— **验收一律按语义（消息序列与内容），不许按字节逐字比对** |
| **多一个我们自己的事件类型** `app/notice`（dsh 的 58 里没有） | 界面上的 system 提示行既**不能进模型上下文**（它不是给模型看的）、也不是提示词 ⇒ dsh 那边没有对应物。`ignorable: true`，且一律用 `app/` 命名空间，避免与 dsh 将来新增的类型撞名（§4 第 6 条；理由见 §十 第 5 条） |
| **多一个我们自己的事件类型** `app/turn-blocked`（**2026-09-30 增**） | 一轮**在开轮批次就没开起来**（瞬时失败 fail-closed / 体积类确定性拒绝 / 用户已停止）时，日志里**既没有 `turn/start` 也没有提问**，而轮内行（回答 / 工具结果）照旧落库 —— 且投影按「找不到 `turn/start` 就丢整组」把那些行一并丢掉。于是「这一轮为什么没开起来」无处可查。它是**审计行**：不参与装配、不进模型上下文、`ignorable: true`。同批还修掉了守卫的置位时机（守卫从「意图」改成「日志里真的有 `turn/start`」），否则收尾会写出一条没有 start 的孤儿 `turn/end` |
| **`compaction/start` 的 `turn` 恒为数字**（dsh 允许 `null` = 手动触发） | 我们的轮号在开轮事务里就已分配 —— 手动 `/compact` 也是普通提问、照常开轮 ⇒ 审计行总有轮号可指，不需要 `null` 这一档。`step` 倒是必须 `null`：摘要不开步，而 surface 行不允许 `null`（§3.3） |
| **不做** `image` / `file` 内容块 | 现在没有多模态输入；块集合留了扩展位 |
| **不做** fork 谱系 / 子 agent 深度 / 预设 | 我们没有这些域 |
| **不做** 38 个将来类型的 `data` 形状 | 预写形状一定会猜错（§4）；改为登记类型名 + 留机制 |
| header 不用独立文件行 | 我们本来就有 `AskSession` 表，复用它（§3.4） |

---

## 四、扩展机制（留接口）

> **唯一定义处**：本节是「以后怎么加事件类型」的唯一权威；§3.2 只登记类型名，形状按本节的规则在将来补。

1. **`ignorable` 语义真实现**：读方遇到不认识的 `type`，没标 `ignorable` 就**拒绝重建**（宁可拒，不静默丢）；标了才跳过。
2. **类型注册表**：`type → { 是否 surface、`data` 校验 schema、谁能写、装配 / 展示谁读 }`。TS 侧用声明合并（对齐 dsh 的 `SessionEventMap`），运行时用同一张表校验 —— **一处定义、两处强制**。
3. **surface 白名单只有 4 个**（`system/message` / `user/message` / `assistant/message` / `tool/result`）：只有它们能带 `surfaceOp` 与 `sourceEventSeqs`。编译期 + 写入端点双重强制（对齐 dsh 在 `Session.append()` 处的强制）。
4. **版本与变更规则**：`AskSession.eventFormatVersion`（§3.4）。新增 `type` 不升版本；改已有类型的 `data` 语义才升版本 + 写迁移。
5. **类型摘要**：给每个已定义 `data` 形状算摘要（字段名 + 类型），语义一改就报红（对齐 dsh 的 `persistence-catalog` 摘要机制）。
6. **我们自己的类型用 `app/` 命名空间**（当前只有 `app/notice`）。dsh 的 58 个按域前缀分（`turn/` `step/` `tool/` `hook/` `team/` …），`app/` 不在其中 —— 这样 dsh 将来新增类型不会与我们撞名，也让「dsh 的 58」这条口径保持干净。我们自己的类型**同样要登记**（类型名 + 形状摘要 + 有没有写入方 + `ignorable`），只是**不计入**那 58。

**外加一条抄自 dsh 包约定的规矩**：某个域**不打算实现**时，必须写明「为什么没有可检查项」，不允许留空壳 —— 对应到我们这里，就是 §3.2 那 42 个类型必须逐个有「将来谁写它」的一句话，否则不许登记。

---

## 五、写入路径

> **唯一定义处**：本节是写入端点、`seq` 分配、幂等、水位与 write-ahead 的唯一权威。
>
> ⚠️ **2026-10-12（额度模型 M3 / P0-14）：图中的「自费（浏览器）」那条通道与它的端点
> `POST /api/ask/sessions/[id]/events` 已整体删除**（自费路径 2026-10-11 先删、端点在 M3 删）。
> 事件现在**只由服务端写**：`src/agent/events/writer.ts` 的 `writeSessionEvents()`。
> 下面的图与 write-ahead 语义保留为**当时的契约记录**；`seq` 分配、幂等与注册表校验三条仍然有效
> （它们是写入器的实现契约，只是入口没了）。
>
> ⚠️ **2026-10-12（P0-5）：免费路径也补上了这条纪律** —— 开轮批（`turn/start` + 选区块 + 提问）
> 现在由开轮事务（`openTurn`，`src/agent/turns/turnOpening.ts:113`）在**发上游之前**落库，
> 理由与本节第 1 条同源（提问没落库就发请求，日志里会出现「模型答了一个没人问的问题」），
> 另加一条：请求幂等键的认领必须发生在花钱之前（见 [`一次提问的生命周期.md`](../../../docs-v2/划词问答/一次提问的生命周期.md)）。
> 收尾批（回答 + `turn/end`）仍留在结算事务里 —— **两批分属两个事务是有意的**：
> 崩在中间留下「有问无答」的半轮，而投影判它 `interrupted`、界面显示「未完成」（提问不丢）。
> ⚠️ **2026-10-15（M8 合一）**：开轮批不再单独一笔事务 —— 它与预扣、（首轮）建会话行同一笔提交，
> 于是「被拒的轮」不再留下零事件行；批次划分（开轮 / 收尾）与上面那条「半轮」取舍不变。

**`seq` 分配的两条硬规则**（`src/agent/events/writer.ts` 的实现契约）：

1. **分配与写入必须同事务**：投影的唯一依据是 `seq` 升序，而位置语义（谁在谁前、将来 `replace`
   的端点解析）建立在「扫描顺序 = 行到达顺序」上 —— 分开做就会出现「`seq` 小的反而后到」。
2. **SQLite 是单写者**：并发写撞 `SQLITE_BUSY` 或 `(sessionId, seq)` 唯一约束都**不是错误**，是
   「稍后再来」⇒ 必须在**新事务**里重算 `seq`（就地 +1 会拿着旧快照继续撞）。
   并入调用方事务（`tx`）时**不重试** —— 那个事务的重试策略由调用方决定，越俎代庖会重复它的副作用。

```
自费（浏览器）                         免费（服务端）· 后台
  loopTrajectory / surfaceRecorder 产生事件
    → 本地 outbox（离线兜底；现有归档队列就是雏形）
    → POST /api/ask/sessions/[id]/events   （批量、幂等 id）   ← 🗑 已删（2026-10-12）
         ↓ 服务端事务：按注册表校验 data → 分配 seq → 落库 → 返回 { seq, throughSeq }
    → 确认后才发模型请求（沿用 write-ahead 语义：首问失败 fail-closed —— 本节就是这条语义的权威处）
```

- 三个写端点（`/surface`、`/steps`、`/messages/log`）**收敛成一个** `events`。
- **免费路径必须同批切换**（服务端写 `user/message` → 调上游 → 写 `assistant/message`），否则又变成第二套真相。
- 客户端保存**确认水位**（已落库到哪个 `seq`），断线重投只补后缀；幂等靠 `id` 撞主键即成功（现有机制，不用新增）。
- 服务端按注册表（§4）校验：`type` 白名单、`data` schema、surface 白名单、表面积与批量字节上限。

**一轮内的事件顺序 = 因果顺序**（2026-09-24 落地，**2026-09-27 收敛写通道**）。`seq` 由**到达顺序**分配，
所以「谁先到」必须与「谁先发生」一致。2026-09-27 起写通道只剩**两个直写边界 + 一条队列**：

- **直写（等确认）**只有两处：**开轮批次**（`turn/start` + 选区块 + 提问）与**收尾批次**（`turn/end` + 护栏提示行）；
- **其余全部走归档队列**（回答、`tool/result`、`step/*`、`tool/call`），且在**产出那一刻**入队
  （`agentLoop.ts` 的 `record…` 系列），不再等「下一次 `callModel` 入口」。
  旧写法把回答与 `tool/result` 也放在那次直写里，于是轮内是一批「迟到」的行：终局那一步后面没有下一次
  调用，才需要 `archiveFinalAnswer` 这个**补投**去堵缺口 —— 现在那条路与那个概念一起删掉了。

保证顺序的是下面几条，缺一条顺序就不再是因果的：

1. **开轮批次在循环之前落库**：驱动导出 `commitTurnOpening`，调用方
   在 `runAgentLoop` 之前 await 它。
   `turn/start` 与当轮提问同批，因此必然早于该轮任何 `step/*` ——
   `step/start` 要等循环广播 `model_call_started` 之后才入队。**它是唯一「必须先落库再发请求」的行**：
   提问没落库，日志里就会出现「模型答了一个没人问的问题」，而下一轮的装配会照着这份缺行历史继续跑。
2. **两个直写边界（开轮 / 收尾）发送前都先刷卡队列**：走的是同一份 `createSurfaceWriteAhead().write` —— 它先 `ArchiveChannel.drain(ARCHIVE_DRAIN_TIMEOUT_MS = 1200)` **等队列落定**
   （队列空 + 无在途 flush 才返回；**只为窗口内可能到期**的重试等，等不到就立即返回），
   再 `ArchiveChannel.absorb` 把队列积压并进同一批、**排在批首**（取队列前缀，在途/退避中/超预算的都不动），
   与本批在**同一个事务**里按顺序拿号；只有整批确认才 `ArchiveChannel.settle` 摘掉它，其它出口
   （拒绝 / 瞬时失败 / 中断 / 网络异常）原样留在队列里重试 —— 那些行是已发生的事实。
   队列无事可做时这段等待不发请求、立即返回。
   ⚠️ 上限必须**大于**队列首档重试退避：两者相等时，
   「补投回来的行会不会落在直写批次之后」就是掷硬币 —— 谁先到点谁赢（2026-09-30 实测过两侧：
   收尾档 `tool/result=11 > turn/end=6`，开轮档同理，超车者换成上一轮遗留的待重试行）。
3. **轮边界由循环开、也由循环关**：`turn/end` 只从循环的收尾出口写
   （`loopLifecycle.ts` 的 `conclude` → `endTurnOnce`；`agentLoop.ts` 只在四条出口上叫它），
   **异常路径也要经过它** —— 模型调用失败被原样抛出时若不开轮，那一轮永远停在 `turn/start`，
   而下一轮会算出**同一个轮号**（`turns.length + 1` 数的是 `turn/start`），两轮从此串在一起。
   轮级细码（护栏的精确原因）落 `turn/end.errorCode`；面向用户的说明落一条 `app/notice`
   （**不掺进回答正文**：护栏是回答产出**之后**才判定的，正文那时已经落库了）。
4. **工具调用记录在派发那一刻写**（`tool_started` 分支；
   2026-09-24 从 `tool_settled` 挪来）：它排在所属那一步 `step/start` **之后** ⇒ 落在该步的 start / end
   **之间**，并且早于自己那次调用的 `tool/result`。工具跑飞 / 页面被杀时，留下的正是「派发过、没结算」
   的记录 —— 缺 `step/end` 才恰好是「这步没跑完」的证据（§3.2 第 8 项要的就是它）。
5. **步边界由循环开、也由循环关**（2026-09-27）：`step/start` 由 `model_call_started` 写，
   `step/end` 由 `step_finished` 写 —— 后者由循环在「这一步的事实全部交出去之后」广播
   （工具跑完、或没有工具、或取消 / 失败收尾），所以它是该步的**最后一条**。
   ⚠️ 从前 `step/end` 挂在「快照状态不是 running」上，于是它落在工具之前：`step/end` 已落库而
   `tool/result` 还在队列里，**「步已闭合 ⇒ 这一步的事实已齐」这条判据就不成立**（dsh 的形状相反：
   `assistant/message`、`tool/call`、`tool/result` 全在 `step/start`…`step/end` 之内）。
   一步 = **一次模型调用 + 它触发的全部工具执行**（工具执行不占步号，`tool/call` / `tool/result` 的
   `step` 就是发起它的那次调用），步号因此数的是模型调用次数（`maxStepsPerRun` 的口径随之变化）。
   ⚠️ 强度**不及 dsh**：dsh 在「顶层工具正文运行前」强制 flush 且**失败即阻止**（§2.4），
   我们这一档仍是**尽力而为**（归档队列 fire-and-forget：`pagehide` 有 `sendBeacon` 兜底、
   本机 outbox 下次打开重投，但进程级强杀仍可能丢最后入队的那一两条）—— 买的是「不把工具执行
   卡在一次同步往返上」，这个取舍是有意的。

顺序由校验探针钉着：轮第一条是 `turn/start`
（`system/message` 可更靠前）、轮最后一条是 `turn/end`、所有 `step/*` 与 `tool/call` 落在轮边界之内；
`checkToolCallWrapped()` 另钉一条：**每个工具步的 start / end 之间恰好一条 `tool/call`**。
`callerorder` 场景走**真实调用方**（而不是探针自己模仿），验「开轮批次确实在循环之前」。
⚠️ 读侧**不依赖**这个顺序（投影按派生列 `turn` 分组、步按 `stepIndex` 排序）⇒ 顺序错了界面看不出来，
这里钉的是「日志可按 `seq` 前缀回放」的语义（§3.2 第 3 条的「有 start 没 end = 这步没跑完」、本节的确认水位）。
⚠️ 与 dsh 样本的刻意差异：**提问排在 `step/*` 之前** —— 提问先落库是首问 fail-closed 的前置条件，
免费路径同样如此（开轮批 = `turn/start` + 选区块 + 提问，见 §五 头部与 `src/agent/turns/turnOpening.ts:113`；
收尾批 = 回答 + `turn/end`，在结算事务里）。

---

## 六、读取路径（投影）

> **唯一定义处**：本节是投影输入输出与「端点形状不变」的唯一权威。

一个纯函数投影 `projectSession(events, 会话元数据)`，输出四个读模型：

| 输出 | 内容 | 谁用 |
|---|---|---|
| `messages` | 当前 surface 的消息序列（含遮蔽处理、工具配对校验） | 装配 |
| `turns` | 每轮：提问、回答、状态、用量、选区引用、费用 | 气泡 / 引用行 / 用量徽标 / 历史列表 |
| `steps` | 每步：类型、工具名、状态、耗时、错误、思考 | 轨迹 |
| `usage` | 累计 token 与费用（费用按价格表现算） | 用量环 / 后台 |

- **端点对外形状全部保持不变**（`/steps`、消息接口、事件读端点内部改成「读日志 → 投影 → 输出原形状」）⇒ **前端组件一行都不用改** —— 这是迁移的安全阀，也是「界面也切成投影」可行的关键。
  ⚠️ **2026-09-26 更新**：这条安全阀在**面向用户的详情端点**上已被主动撤掉 —— 它现在直接交投影（轮 / 提示 / 步 + 每轮花费），`GET /api/ask/sessions/[id]/steps` **已删除**，客户端映射收敛成 `@/components/ask/utils/sessionTimeline` 的一份。后台审计端点仍用行形状（`buildSessionMessageRows`）。本文其余处出现 `/steps` 时按当时的现状读。
- 装配 = 折叠 surface（含 `surfaceOp:'replace'` 与配对校验）→ 中立内容块 → **`serialize()` 翻成厂商线格式**。`serialize` / `parse` 必须是**一对纯函数**（无时间戳、无随机数），这样「发给模型的字节」从「存的」变成「可重算的」而逐字节稳定 —— 这是 05 §三 前缀冻结的前提。
- 投影是纯函数 ⇒ 客户端、服务端、后台审计、导出**共用同一份**规则。

**投影必须覆盖界面的全部读点**（下表逐行来自今天读 `AskMessage` / `AskStep` 的代码；**漏一行就是那个界面空白或 500**，所以它同时是 P1 的施工清单与验收清单）：

| 界面要的东西 | 今天从哪读 | 事件流里的来源 |
|---|---|---|
| 提问正文 + 引用行 | `AskMessage.content` / `selectionQuote` / `selectionHeading` / `selectionExcerpt` | `user/message` 的 `data.message.content` + `data.selection` |
| 回答正文（可解释到步） | `AskMessage.content`（各步首尾相接）+ `AskStep.modelContent` + 字符偏移互推 | 逐 step 的 `assistant/message.content` 里的 `text` 块 —— **不再需要字符偏移** |
| 思考过程 | `AskStep.reasoningContent` | 同一个 `assistant/message.content` 里的 `reasoning` 块 |
| 工具块（名 / 参数 / 结果 / 状态） | `AskStep.toolName` / `toolArguments` / `toolResult` / `status` | `tool/call` + `tool/result`（+ `step/end` 的 `status`） |
| 每步耗时 / 起止 | `AskStep.latencyMs` / `startedAt` / `finishedAt` | **两行的 `time` 列**：开始 = `step/start`，结束 = `step/end`（`step/end` 的 data 只留 `status` / `errorCode`；缺 `step/end` ⇒ 没有结束时刻） |
| 中断 / 错误 / 「回答被截断」 | `AskMessage.aborted` / `errorCode` | `turn/end.reason`（`aborted` / `error` / `max_steps`）+ **`assistant/message.errorCode`**（轮级结论码：六态分类器的码，或护栏停止原因本身）+ `step/end.errorCode`（某一步的码）。⚠️ 前两者分工固定：`reason` 是**粗档**（日志枚举只有四值），精确原因看 `errorCode` |
| 「未完成轮」（有开轮、无 `turn/end`） | 旧形状里**没有对应物** —— 这类轮一条消息都不产生，界面上**整轮静默消失**（只剩提问） | ⚠️ **不是 `running`**：投影是冷读产物，日志只认「开过 / 关过」，没有结束行就是**终止态** ⇒ 判 `interrupted`；渲染侧**不设「该不该画」的判据** —— `turns` 由构造只装开过的轮（找不到 `turn/start` 的组整组丢弃），所以**每一轮都画**，状态交给徽标（未完成 / 已中断 / 截断三档分开；「未完成」= 页面离开时内容没保存，与用户主动中断不是一回事） |
| 模型 / provider / 协议 | `AskMessage.model` / `provider` / `protocol` | `request/context` + `model/selection` |
| 用量徽标 / 成本面板 | `AskMessage.inputTokens` / `outputTokens` / `cachedTokens` / `costCnyMicro` | `assistant/message.data.usage`（注意字段名是 `cacheReadTokens`）。⚠️ **费用不在投影里算**：投影是纯函数、不读价目表；`costCnyMicro` 与 `estimated` 由**读端点**（或界面）按价格表现算 —— 与既有 `/messages/log` 的口径同源 |
| 历史列表（最后一条 / 累计 token / 标题） | `AskMessage` 聚合 + `AskSession.title` | `turns` 投影 + `session/title` |
| 后台审计 / 6 天趋势 | `AskMessage` 聚合 | `turns` / `usage` 投影 |
| 轨迹按轮分组 | `AskStep.userMessageId` 锚到 `AskMessage.id` | `turn` 坐标（§3.1 已把 `userMessageId` 删掉、分组由 `turn` 取代） |
| **界面的 system 提示行**（「⚠️ 提示：免费额度已用完」这类） | `AskMessage`（`role='system'`、`provider='system'`） | **我们自己的 log-only 扩展类型 `app/notice`**（`ignorable: true`，不在 dsh 的 58 里；§3.2 · §4 第 6 条）—— 它只喂展示，**不进模型上下文** |

---

## 七、迁移分期

> **施工单**：本节是分期、每期验收与回滚的唯一权威。
>
> **前提（2026-09-21 定）**：库里只有**本地开发 / 测试数据，尚未上线** ⇒ **不做数据迁移**：直接**建新表 → 换代码 → 删旧表**。⚠️ 这条前提一旦不成立（上线后），P1 必须改回「手写迁移 + 双写对账」那套。

| 阶段 | 内容 | 验收 | 回滚 |
|---|---|---|---|
| **P0 定形状** | 事件信封、类型词汇、`data` 形状、扩展机制、字段可见性边界写进本文 | 评审通过；边界无歧义 | 文档改动 |
| **P1 全量切换**（一次做完，**不留中间态**） | 建新表 → 换写入（自费 + 免费两路）→ 换装配 → **换界面的全部读路径** → 删 `AskMessage` / `AskStep`；见 §7.1 | §7.2 的三条收尾检查全绿 | `git revert` + 重建库 |
| **P2 加能力**（可选） | 遮蔽 / 剪裁（05 §五 P1-1）、全文外置、`request/header` 完整化、会话列表汇总缓存 | 按 05 §五 的验收 | 各自独立 |

### 7.1 P1 施工单（一次做完）

> ✅ **执行完毕（2026-09-21）**：下面各步里 **1~10 已完成**，`AskMessage` / `AskStep` / `AskSurfaceEvent` 三张表已随迁移 `20260921172530_drop_legacy_ask_tables` 删除（SQL 是纯 `DROP`），旧写通道（归档队列的 `message` / `step` 两个 target、`archiveMessage.ts`）与旧端点（`/messages/log`、`steps` 的 POST、`/surface`）全部删除，读侧六条路径（装配 / 轨迹 / 列表 / 详情 / 后台审计 / 后台大盘 + 上下文仪表）全切投影，两支探针重做并全绿（写入 7 场景 / 投影 11 项）。
> **⚠️ 只剩第 11 步（清浏览器残留）没做** —— 它必须由人在**本机浏览器**里执行：localStorage 的归档 outbox 里可能压着旧形状事件，而端点「不合法即整条丢弃」会静默不收（不报错、也不入账）。清法：清掉本机浏览器 localStorage 里的归档 outbox 与旧会话 ID。
> 本文下面各步保留原文，作为**当时的判据与顺序**留痕（尤其第 8 步那个「先拆环、再停写」的顺序，是实测出来的依赖）。

**为什么不留中间态**：只换装配、界面仍读旧表 ⇒ **两套机制同时运行**：界面一个真源（`AskMessage` / `AskStep`）、装配另一个（事件流），同一次回答的 token / 费用记两份账，而且 `useContextUsage`（读 surface 投影）与 `AskCostDetailPanel`（读 `AskMessage`）已经在**同一屏上各读各的**。这正是本文要根除的东西，没有理由为了「分期」把它造出来。

| # | 步骤 | 动哪里 | 注意 |
|---|---|---|---|
| 1 | 改 schema：删 `model AskSurfaceEvent`，按 §3.1 加 `model AskSessionEvent` | `prisma/schema.prisma` | `surfaceOp` / `sourceEventSeqs` 可空无默认；`turn` / `step` 是派生列 |
| 2 | 生成并应用迁移 | `pnpm prisma migrate dev --name ask-session-event-log` | 生成的就是 `DROP` + `CREATE`。⚠️ **别用 `migrate reset`** —— 会连 `Article` / `Project` / `User` / 免费额度表一起清空。想先看它动什么：`migrate dev --create-only` |
| 3 | 换写入端点，并改名 `/surface` → `/events`（§5 的名字） | `src/app/api/ask/sessions/[id]/surface/route.ts` 及其目录 | 校验器按 §3.1 四条规则重写；**同时新增 `system/message` 的写入方**（提示词从「现拼不落库」改为落库，§1.2 缺口 B / §十 第 3 条） |
| 4 | **免费路径写入事件**（**切界面的硬前置**） | 免费侧现状是**单跳流式**（`src/agent/*` 里没有 `runAgentLoop`），但一轮照样能记：`turn/start` + `user/message` + `assistant/message` + `turn/end` 用**同一套** `sessionEventBuilders` 就能产 | ⚠️ **必须先做这一步**：免费那侧的一轮目前只存在于 `AskMessage` / `/messages/log` 里，一旦界面（列表 / 详情 / 后台）改读事件日志，**免费问答的气泡会整片消失**。写入逻辑宜抽成**服务端共享模块**（`/events` 端点与免费路由共用一份「分配 seq + 落库」），不要在免费路由里另写一套 |
| 5 | 新建投影 `projectSession(events, 元数据)` | 新模块（纯函数：不 import prisma / next / DOM） | 输出 §6 的四个读模型；**§6 的覆盖表逐行对上**，漏一行 = 缺一项功能 |
| 6 | 换装配读侧 | `src/agent/session/readModels.ts`；`surface.ts` 已于 2026-10-01 并入 `sessionEvents.ts` | 读 `data.message`；**删掉**按 wire 协议字段解析 `tool_call_id` 那套防御（中立块直译） |
| 7 | 换**界面**读路径（四条）+ `app/notice` 的写入方 | `/api/ask/sessions`、`/api/ask/sessions/[id]`、`/api/ask/sessions/[id]/steps`（✅ 已切；⚠️ **2026-09-26 该端点已删除** —— 轨迹改随详情端点的投影下发）、`/api/admin/ask/*`；`conversation/index.tsx` 里 `archiveMessage({ role: 'system' })` 那条改写成 `app/notice`（§3.2） | ⚠️ **前置：第 4 步必须先完成**（免费路径写事件）—— 否则切完列表 / 详情，免费问答的气泡会消失。端点**对外形状不变**（§6 的安全阀）⇒ 前端组件尽量不改；轨迹的按轮分组改由 `turn` 承担（不再需要 `userMessageId`） |
| 8 | **删旧表 + 停旧写** | `DROP TABLE AskMessage` / `AskStep`；清掉归档队列里它们的通道 | 判据见 §7.2：**先 grep 清零再删**。⚠️ **顺序不能反**（2026-09-21 实测发现的依赖）：<br>① 先**拆环** —— 免费路径结算里 `tx.askMessage.findFirst({role:'user'})` 是 `user/message` 事件的锚点 id 来源，停写它必须先把这个 id 从 `persistUserMessage` 透传进 `finishTurn` → 结算参数；<br>② 再停两处 `askMessage.create`（免费入口 handler 的 `persistUserMessage`、`turns/settlement.ts` 的结算）—— 注意后者的返回值 `{message}` 有消费方，要一并改成事件侧；<br>③ 停客户端旧写（两条 `enqueueMessageArchive` 与 `enqueueStepArchive`）并删 `archiveMessage.ts`；<br>④ 收窄归档队列（去掉 `message` / `step` 两个 target 与对应端点函数）；<br>⑤ 删三个旧端点（`/messages/log`、`/steps` POST、`messages` 路由旧分支）；<br>⑥ `migrate dev` 删表 + **同步文档行号**（这一步必撞门禁） |
| 9 | 换探针 | 探针（含它注入的 `/surface` 失败场景） | 它是本期的回归网 |
| 10 | **重起进程** | 停 `pnpm dev` 再起 | ⚠️ 改 schema 后热重载不刷新客户端打包 ⇒ `prisma.askSessionEvent is undefined`，会被误判成代码 bug |
| 11 | 清浏览器残留 | localStorage 的归档 outbox + 旧会话 ID | outbox 里可能压着**旧形状**事件；端点「不合法即整条丢弃」会**静默不收**（不报错、也不入账），不清就会以为写进去了 |
| 12 | **同步文档与门禁** | 06 / 07 的 `文件:行号` 引用 + `scripts/check-surface-doc.mjs` 的 `PLANNED_PATHS` / `REMOVED_PATHS` | `pnpm lint` 挂着该门禁：按行号校验引用、按路径查幽灵引用（端点改名会让旧路径变幽灵）。行号改不动的引用可只留文件名 |
| 13 | 验 | `pnpm lint`、`pnpm exec tsc --noEmit`、真跑一轮问答 + 逐个界面（对话 / 历史 / 控制台 / 后台 / 轨迹） | `pnpm smoke` 用独立 `smoke.db`，不受本次影响 |

**P1 明确不做**：不做数据迁移 / 双写 / 对账脚本；不写 `surfaceOp:'replace'` 的压缩逻辑（只留形状）；不写那 42 个类型的 `data` 形状（§4）；**不保留任何「老行 / 老会话兼容读」分支**。

### 7.2 收尾判据（删旧表的条件 = P1 的最后一步，不是另一期）

「有没有读者」问的是**代码调用点**，与库里有没有数据无关：空表 `SELECT` 返回空数组，**缺表直接抛错**（Prisma 报表不存在）→ 接口 500。所以「数据可弃」省掉的是**迁移**，省不掉**改读者**。

| 表 | 今天的读者（代码） | 删前必须 |
|---|---|---|
| `AskMessage` | `/api/ask/sessions`、`/api/ask/sessions/[id]`、`/api/ask/sessions/[id]/messages/log`、`/api/admin/ask/dashboard`、`/api/admin/ask/sessions/[id]` | 这些请求全部改读投影 |
| `AskStep` | `/api/ask/sessions/[id]/steps` + UI 三处拉取（`useAskMessages.ts`、`history/AskHistoryList/index.tsx`、`askConsole/services/sessionMessages.ts`） | 轨迹改读投影，其写入通道停用。⚠️ **2026-09-26**：该读端点已删除，三处拉取改成详情端点投影里的一件（`projectionToMessageItems`） |

**三条同时成立才能删**：

1. `grep -rn "prisma\.askMessage\|prisma\.askStep" src/` **零命中**；
2. 对话页 / 历史列表 / 控制台 / 后台审计 / 轨迹面板**五处都跑通**（空库也不报错）；
3. 免费路径也在写事件流（否则删表后免费问答直接断）。

每期的前提：**动 Prisma schema 后必须重起进程**（项目踩坑记录：加列 / 加表在旧进程上表现为 `undefined` 或 `Unknown field`）。

---

## 八、代价与风险

| 风险 | 对策 |
|---|---|
| **不做双写 ⇒ 切换是一次性的**（且**包含界面**） | 没有过渡态、也没有对账网：P1 必须**一次跑通端到端**（探针 + 一轮真实问答 + 五个界面），出问题只能整体回退（`git revert` + 重建库）。本地数据可弃，这是可接受的代价 |
| **投影必须覆盖界面全部读点** | §6 的覆盖表逐行点名（今天读 `AskMessage` / `AskStep` 的每个字段 → 事件流来源）。**漏一行 = 那个界面缺块或 500**，而且 `tsc` / `lint` **抓不到**：组件拿到的仍是"合法但为空"的数据，只有人跑一遍界面才看得见 |
| **事件模型定型后难改**（它同时喂装配与展示） | P0 必须把「字段给不给模型」定死；这条边界模糊正是当年 `tool_choice` 缓存事故的温床 |
| **单点写入**（三合一后只剩一个入口） | 保留 outbox + 幂等 id；失败时界面明确提示「本轮未发出」（现有 fail-closed 文案） |
| **免费路径掉队** | 与 P1 同批切换，不许一边新一边旧 |
| **列表页变慢**（日志越长，投影越贵） | P3 汇总缓存（可丢弃、可重算） |
| **体积** | 净减四份重复副本，事件 JSON 变宽；总体大致持平。全文外置留到 P3 |
| **回归面大** | 端点形状不变 + 探针作为回归网，先把探针改成读事件流 |

---

## 九、与既有结论的关系（要同步修订的）

1. **「三角色分工」已由本文 §3.1 取代**（权威转移已完成）；06 其余结论继续有效。
2. **write-ahead 的失败三分支**保留（权威在本文 §5），本文只换写入端点为 `events`。
3. **05 §五 P1-1 的压缩 / 剪裁**在本文拿到落点（§3.1 的 `surfaceOp` / `sourceEventSeqs` + §3.2 的 `compaction/*`）。
4. **05 §三 的前缀冻结**依赖本文 §6 的 `serialize` 纯函数约束。
5. **不回传思考块是我们**明确的实现选择**（2026-10-09 登记），不是遗漏**：装配只取 text 块（`blocksToText`），`toWireMessage` 不带 `reasoning_content`。它与 dsh 的做法（§2.3：**在每一个带思考的轮回传**）**不同**，这是刻意的 —— 思考只作展示与审计，不进上下文：不占每轮输入 token，也让「思考块不是回答的一部分」这条界面语义在线上保持一致。
   ⚠️ **已知风险**：DeepSeek 现行文档写明「请求带 `tools` 时，历史 `reasoning_content` **必须全量回传**，否则 400」，而我们不带却**实测跑通** —— 待核实的是那条强制对 `deepseek-flash` 是否生效。真被拒时的改点只有一处：`toWireMessage`（装配侧的 `reasoning` 块一直都在）。
   （历史备注：代码里那批断言「上游要求不带思考」的注释**是编的**，与 §2.3 的 dsh 事实相反 —— 它们已于 2026-09-30 与 2026-10-09 清掉，`prisma/schema.prisma` 里那一处随 `AskStep` 表删除而消失。清掉它们**不是**因为「不回传」错了，而是因为「上游要求不带」这个理由不存在。）
6. **`AskSurfaceEvent` 的表名与列注释**在 P1 一次性替换：**建新表 `AskSessionEvent` + 删旧表**，不做数据迁移、**也不需手写迁移**（本地测试数据可弃 ⇒ Prisma 生成的 `DROP` + `CREATE` 正是想要的，见 §7.1 第 2 步）、列按 §3.1 增删（含「选区两份」那条，本文沿用其规则）。
7. **实施入口已加**（✅ 2026-09-21：历史进度表已登记「会话事件日志」一行、指向本文 §〇）。

---

## 十、待拍板

1. ~~是否现在就启动 P1（还是只做 P0 定形状、等压缩/剪裁开工时一起做）~~ **已定并执行（2026-09-21）：启动，且 P1 已全量落地**（§7.1）——「三表 + 事件流长期并存」这个最危险的状态随之消除。
2. ~~表名与列~~ **已定（2026-09-21）**：模型名 = **`AskSessionEvent`**（`AskSurfaceEvent` 弃用），`role` / `sourceKind` 列按 §3.1 删掉。做法是**建新表 + 删旧表，不做数据迁移**（本地数据可弃，§7 前提）⇒ **不需要手写迁移**：Prisma 生成的 `DROP` + `CREATE` 正是想要的（§7.1 第 2 步）。⚠️ 但**有正式数据的场合不适用这条** —— 那时 Prisma 把 model 改名当「删表 + 建表」会清空数据，必须手写 `ALTER TABLE ... RENAME TO`（Post→Article 改名坑见 [`数据模型与事件日志.md`](../../../docs-v2/划词问答/数据模型与事件日志.md)）。
3. ~~`system/message` 是否从第一版就写~~ **已定（2026-09-21）：写**。对齐 dsh 就该写（否则提示词改版后无法复盘「当时发的是哪一份」）；代价是每轮多一行 + 提示词变化要追加新行。它**当时没有写入方**（`buildAskSystemPrompt` 现拼不落库，§1.2 缺口 B）⇒ P1 已补上这一处**新增写入方**。
4. ~~老会话~~ **已定（2026-09-21）**：**清库**（本地测试数据，不做导入）。连带后果：`session/end-seed` 从此没有写入方 ⇒ 从「现在就有写入方的 17 个」退到 **16 个**，§3.2 的剩余表变 **42 个**（含该类型，并按 §4 的规矩写明「为什么没有可检查项」）。
5. ~~界面 system 提示行的落点~~ **已定（2026-09-21）：走 ①**——新增**我们自己的 log-only 扩展类型 `app/notice`**（`ignorable: true`，按 §4 的注册表登记，计在 dsh 的 58 **之外**）。理由：它**不能进模型上下文**，而 dsh 的 `system/message` 是提示词；另一条「由投影派生」只能覆盖一部分 —— **发送前失败**（如额度不足，客户端直接拦）那条路径**没有任何事件可派生**。它也顺带立起「58 不是封闭集合，我们也能加自己的类型」这条规矩（命名空间见 §4 第 6 条）。
