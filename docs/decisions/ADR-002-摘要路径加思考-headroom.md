# ADR-002 摘要路径给思考留 headroom

**时间**：2026-11-01（实测触发日；落地提交日未从 git 确认）

**状态**：已采纳

**背景**：`max_tokens` 同时约束思考与正文。2026-11-01 实测 deepseek-reasoner：预算 2,048 全部烧在 reasoning，正文 0 字符，走向 `empty_summary`；而失败分支仍按已花用量结算，所以一次空摘要是纯损失（`src/agent/driver/summaryCompaction.ts` 的 `writeFailure`）。

**可选方案**

| # | 方案 | 代价 | 结论 |
|---|---|---|---|
| A | 不设 headroom：`max_tokens = summaryMaxTokens`（2,048） | 实测正文 0 字；`empty_summary` 失败后仍按已花用量计费 | 否 |
| B | 正文 2,048 + 固定 headroom 4,096 | 单次请求上限抬到 6,144；可用额度不足 4,224 时整次摘要被跳过 | **采纳** |
| C | 关闭思考 | 当前通道无实现路径：思考由上游模型决定，仓内没有开关 | 否 |

**理由**：选 B——A 已实测产不出正文，C 没有落地入口。4,096 按推理模型单次思考量级取的固定值，宁可抬高请求上限也不让正文被饿死，因为一次空摘要是全额白烧。

**可逆性**：可逆——只改常量 `COMPACTION_REASONING_HEADROOM_TOKENS`，不动数据与协议。

**回看日**：2027-01-13

**其他说明**
- 副作用：headroom 固定后抬高了跳过阈值——`available − 4,096 < 128`（即可用 < 4,224）时整次摘要不发请求，低额度用户会更早失去摘要能力
- 关联：`src/agent/events/summaryCompaction.ts`（常量与 `planSummaryOutputBudget`）、`src/agent/driver/summaryCompaction.ts`（调用与失败结算）、`src/agent/quota/budget.ts`（默认 2,048、输出地板 128）
