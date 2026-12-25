# M6 三轮测试报告（ADR-004 方案 A 试行）

## 测试

| 轮次 | run | 规则通过 | 失败 |
|---|---|---:|---|
| 1 | `runs/20261114-183228-e2e.jsonl` | 52/52 | 无 |
| 2 | `runs/20261114-184036-e2e.jsonl` | 52/52 | 无 |
| 3 | `runs/20261114-184834-e2e.jsonl` | 49/52 | `a005 bad_citation`、`b007 not_retrieved + retrieved_wrong_answer`、`b010 retrieved_wrong_answer` |

多数票基线：`baseline.json`（version 2）。

```text
caseSetHash = 8d8976ed15c42d843504ded1a5193a54b58cd975f017b5c029f17beae53af2b8
corpusHash  = 2b97e2ae1280915e5c55ba95b40fe231070ebfd6aae10d93f2094d20c04ed07f
promptHash  = 289d8c41cf9546ea90c8740c91eb838292aa0c865385f284ce3d4af695ebafcc
modelId     = deepseek-flash
```

规则层多数票 52/52；第 3 轮的三处失败是单轮波动，不是三轮共同回归。

## 语义层

判定口径：`answerPass=1` 且（`grounded=1` 或 D 类 `grounded=null`）；三轮取多数票。
本轮 judge 只对 `answer` 的「原文依据」段判 `grounded`，「推测与延伸」段不参与。

| 类 | 条数 | 多数票通过 | pass@3 | 三轮全过 |
|---|---:|---:|---:|---:|
| A | 12 | 12 | 12 | 10 |
| B | 12 | 12 | 12 | 10 |
| C | 10 | 10 | 10 | 9 |
| D | 10 | 10 | 10 | 10 |
| E | 8 | 不判语义 | — | — |

语义分歧只出现在 5 条：

```text
m3-a-009
m3-a-012
m3-b-007
m3-b-008
m3-c-007
```

其余三轮一致。

## 严格 2×2 对比

固定 judge 版本后，四个格子都能算：

| | 旧 judge（整篇回答） | 新 judge（只看事实段） |
|---|---|---|
| 旧提示词 | A 3/12、B 6/12、C 2/10、D 10/10 | A 3/12、B 6/12、C 3/10、D 9/10 |
| 新提示词（方案 A） | A 1/12、B 3/12、C 3/10、D 10/10 | A 12/12、B 12/12、C 10/10、D 10/10 |

旧 judge 使用冻结的 `JUDGE_SYSTEM_PROMPT_WHOLE`，`judgePromptHash=133516ef…`，判整篇回答；新 judge 只判「原文依据」段。

关键结论：

- **固定旧 judge**：旧提示词 A 3/12、B 6/12、C 2/10；新提示词 A 1/12、B 3/12、C 3/10。方案 A 没有提升，A/B 甚至略低。
- **固定新 judge**：旧提示词 A 3/12、B 6/12、C 3/10；新提示词 A 12/12、B 12/12、C 10/10。提升巨大。

这说明：

> 方案 A 的主要作用是把推测内容移出「原文依据」段，让新 judge 不再惩罚它；它并没有证明整篇回答里的无据内容减少。

旧 judge 下没有提升，是因为它仍然会看到「推测与延伸」段；新 judge 下分数高，是因为评分范围被缩小到事实段。

## 结果解读

方案 A 有效的地方：

- 52 条回答全部出现了固定两段；
- 「原文依据」段普遍更短，推测内容被移出事实段；
- `answerPass` 三轮基本稳定，没有出现大面积答非所问；
- D 类范围感知全部通过；
- 产品上可以明确区分“原文事实”和“推测”。

方案 A 没解决的地方：

- 旧 judge 下没有提升：整篇回答仍包含大量推测，方案 A 只是把它换了位置；
- 仍然只是提示词约束，没有服务端校验；
- 模型可以把无据内容写进「原文依据」段；
- 新 judge 只看事实段，分数提升有相当一部分来自评分口径，而不是回答事实更准确；
- 第 3 轮的 `b007` / `b010` 仍是检索与回答错误，不是格式问题。

## 成本

| 轮次 | 输入 token | 输出 token | 墙钟 |
|---|---:|---:|---:|
| 1 | 745,788 | 71,952 | 484 s |
| 2 | 750,735 | 70,695 | 474 s |
| 3 | 751,193 | 71,366 | 487 s |

## 结论

方案 A 的试点结果是 **混合的**：

- 规则层多数票 52/52，结构稳定；
- 新 judge 下 A/B/C/D 全部通过；
- 但旧 judge 下没有提升，说明它没有减少整篇回答的无据内容。

因此不能把方案 A 说成“解决了幻觉”：

- 它解决的是“把事实和推测分开呈现”；
- 它没有解决“模型仍然生成原文没有的内容”；
- 新 judge 的高分有评分口径变化的成分；
- M5 校准尚未按新 judge 口径重做。

如果目标是产品上的分层展示，A 可以继续试用；如果目标是严格保证原文依据，仍需 C 的结构契约和证据校验。


## 当前口径结论（fact 主指标，whole 诊断）

冻结文件：`eval/e2e/spec/evalSpec.ts`（version `2026-11-15`）。

当前执行口径：

```text
主指标        factGrounded = sectioned judge（只判「原文依据」段）
诊断指标      wholeAnswerGrounded = whole judge（判整篇，不设门禁）
辅助          answerPass、structurePass、inferenceLabeled
```

M5 校准：

```text
固定 run      runs/20261114-184036-e2e.jsonl
人工标签      20 条
answerPass    20/20
factGrounded  14/15 = 93.3%
```

M6 三轮事实段多数票：

```text
A：fact 12/12
B：fact 12/12
C：fact 10/10
D：fact 10/10
```

整篇诊断值（不作门禁）：

```text
A：whole 1/12（旧基线 3/12）
B：whole 3/12（旧基线 6/12）
C：whole 3/10（旧基线 2/10）
D：whole 10/10（持平）
```

结论：

```text
方案 A 的分段展示有效；
factGrounded 主指标通过；
wholeAnswerGrounded 只证明“整篇仍有无据内容”，不能作为当前失败门禁；
baseline.json 状态 = fact-primary-accepted-stale-case-set。

本轮 M6 复用引用修复前三轮 run；fact 语义不受引用期望影响，但规则层 caseSetHash 已变，正式规则基线需要重跑当前题集。
```

方案 A 仍不能声称“减少了幻觉”；它只把推测移出事实段。

Fresh M6（2026-11-15）因上游余额不足中断，详见 [m6-fresh-attempt-20261115.md](m6-fresh-attempt-20261115.md)。
