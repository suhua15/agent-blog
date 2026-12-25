# Fresh M6 尝试（2026-11-15，未完成）

## 目的

按当前题集重跑三轮 M6，替换引用修复前的旧 `caseSetHash` 基线。

## 结果

三轮均未形成可用批次：

| 轮次 | run | 结果 |
|---|---|---|
| 1 | `20261115-212056-e2e.jsonl` | 52 条中 47 条完成，5 条 E 因上游 402 失败 |
| 2 | `20261115-212900-e2e.jsonl` | 1 条完成，51 条失败 |
| 3 | `20261115-212921-e2e.jsonl` | 52 条全部失败 |

失败原因：

```text
HTTP 402 Insufficient Balance
向上错误类：insufficient_quota
```

第二轮起通道被自动熔断：

```text
Ask Channel Disabled: 上游通道异常自动熔断: insufficient_quota
```

评测库模型行状态：

```text
id = cmtyg2gi4003qt2qyss6g0nxa
apiModel = deepseek-flash
enabled = 0
monthlyUsedTokens = 3006594
monthlyCapTokens = 100000000
```

## 处理

- 三份不完整 run 已从 `results/runs` 删除，避免被 `write-baseline` 误选；
- 未更新 `baseline.json`；
- 未重算 M6 语义结果；
- 当前 `baseline.json` 仍是 `fact-primary-accepted-stale-case-set`。

## 恢复条件

```text
1. 给上游模型账户充值 / 换可用通道
2. 在评测库重新启用 AskFreeModel
3. 重新执行三轮 M6
```

重跑命令：

```bash
DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" \
pnpm exec tsx eval/e2e/runner/run-e2e.ts --test-run 1
```

三轮完成后，再跑 `write-baseline.ts --runs <run1> <run2> <run3>` 和三份 sectioned judge。
