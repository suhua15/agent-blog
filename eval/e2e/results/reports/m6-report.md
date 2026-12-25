# M6 三轮测试报告（当前题集）

## 测试

| 轮次 | run | 规则通过 | 失败 |
|---|---|---:|---|
| 1 | `eval/e2e/results/runs/20261115-213501-e2e.jsonl` | 50/52 | `b010 retrieved_wrong_answer`、`b011 bad_citation` |
| 2 | `eval/e2e/results/runs/20261115-214308-e2e.jsonl` | 52/52 | 无 |
| 3 | `eval/e2e/results/runs/20261115-215150-e2e.jsonl` | 52/52 | 无 |

多数票基线：`baseline.json`（version 2）。

```text
caseSetHash = bcfe37a53678adfc0931a560d2036bd3945de3ab428bba7a5403049c7f132efc
corpusHash  = 2b97e2ae1280915e5c55ba95b40fe231070ebfd6aae10d93f2094d20c04ed07f
promptHash  = a01d0276e723c9c776a4a3c4355a0fd7afd32999fce2cd68b72ce8fc599ed402
modelId     = deepseek-flash
```

规则层多数票 52/52；第 1 轮的两处失败是单轮波动，不是三轮共同回归。

## 语义层

判定口径：`factGrounded` 为主指标，只看「## 原文依据」段；`answerPass=1` 且（`grounded=1` 或 D 类 `grounded=null`）；三轮取多数票。

| 类 | 条数 | 事实段多数票 | pass@3 | 三轮全过 |
|---|---:|---:|---:|---:|
| A | 12 | 12 | 12 | 12 |
| B | 12 | 12 | 12 | 11 |
| C | 10 | 10 | 10 | 9 |
| D | 10 | 10 | 10 | 10 |
| E | 8 | 不判语义 | — | — |

语义分歧只出现在 2 条：

```text
m3-b-007  第 3 轮失败
m3-c-003  第 1 轮失败
```

两者都被多数票兜住。

## 整篇诊断

本轮没有重跑 `wholeAnswerGrounded`，因此不报告新的整篇值。
上一轮方案 A 的整篇诊断仍是：

```text
A 1/12，B 3/12，C 3/10，D 10/10
```

它只说明“整篇仍有无据内容”，不作为当前门禁。

## 成本

| 轮次 | 输入 token | 输出 token | 墙钟 |
|---|---:|---:|---:|
| 1 | 716,272 | 66,273 | 485 s |
| 2 | 775,507 | 70,821 | 521 s |
| 3 | 849,904 | 74,040 | 531 s |

## 结论

```text
factGrounded 主指标通过：A/B/C/D 多数票全部通过
规则层多数票 52/52
M5 factGrounded 校准 14/15
wholeAnswerGrounded 本轮未跑，仍只作诊断
baseline.json 状态 = fact-primary-accepted
```

方案 A 仍然只能证明“分段展示有效”，不能声称减少幻觉；整篇无据内容仍需结构化契约（17 文档的方案 C）解决。
