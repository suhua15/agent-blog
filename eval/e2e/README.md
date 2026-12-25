# E2E 评测目录

按执行阶段组织：

```text
spec/      评测规范与方案
corpus/    用例与安全 fixture
harness/   用例加载、规则、校验、开轮适配
runner/    跑批、探针、基线生成
judge/     判分器
labels/    校准标签与人工盲表
results/   runs / judged / baselines / reports
db/        评测 SQLite
```

常用命令：

```bash
# 静态校验
DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/harness/validate-cases.ts --strict

# 跑一次完整评测
DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/runner/run-e2e.ts

# 判分（只判事实段）
DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/judge/judge.ts --run <run>

# 整篇护栏
DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/judge/judge.ts --run <run> --judge-mode whole

# 写多数票基线
DATABASE_URL="file:$PWD/eval/e2e/db/e2e.db" pnpm exec tsx eval/e2e/runner/write-baseline.ts --runs <run1> <run2> <run3>
```

规范以 `spec/evalSpec.ts` 为准；产物只在 `results/` 与 `db/`，脚本不读写根目录。
