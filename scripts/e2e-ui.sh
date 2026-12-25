#!/usr/bin/env bash
# ============================================================
# suhua.site UI 回归（第二档验证）— scripts/e2e-ui.sh
#
# 跑的是 Playwright + Midscene 的 UI 用例，**不是**日常秒级回路
# （那是 pnpm lint + tsc --noEmit）。上游模型请求由 e2e/fixture.ts
# 的 page.route 打桩，永不出网。
#
# 用法：
#   ./scripts/e2e-ui.sh                  # 拷库 + 生产构建 + 跑 @ask 组
#   ./scripts/e2e-ui.sh --no-build       # 复用现有 .next 产物
#   ./scripts/e2e-ui.sh --full           # 不按分组，全量跑
#   PORT=3139 ./scripts/e2e-ui.sh        # 自定义端口（默认 3138）
#
# 隔离：跑前把 prisma/dev.db 拷成 prisma/e2e.db（先 wal_checkpoint），
# 退出自动清理——自费路径会真写库，跑在副本上才不脏开发数据。
# ============================================================
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="${PORT:-3138}"
SOURCE_DB="$ROOT/prisma/dev.db"
E2E_DB="$ROOT/prisma/e2e.db"

export DATABASE_URL="file:$E2E_DB"
# 报告与日志落在 e2e/.run（已忽略），缓存同处但进 git
export MIDSCENE_RUN_DIR="$ROOT/e2e/.run"
export E2E_PORT="$PORT"

NO_BUILD=0
GREP_ARGS=("--grep" "@ask")
for argument in "$@"; do
  case "$argument" in
    --no-build) NO_BUILD=1 ;;
    --full) GREP_ARGS=() ;;
    --) ;;
    *) echo "❌ 未知参数：$argument"; exit 1 ;;
  esac
done

if [ ! -f "$SOURCE_DB" ]; then
  echo "❌ 找不到 $SOURCE_DB ；先跑 pnpm prisma db seed"
  exit 1
fi

# WAL 下不能直接拷主文件，先 checkpoint（见 docs/topics/踩坑记录/04-数据库.md）
echo "▶ checkpoint 并拷贝测试库副本…"
sqlite3 "$SOURCE_DB" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null
rm -f "$E2E_DB" "$E2E_DB-wal" "$E2E_DB-shm"
cp "$SOURCE_DB" "$E2E_DB"

if [ "$NO_BUILD" -eq 1 ]; then
  echo "▶ 复用现有 .next 产物"
else
  echo "▶ 生产构建…"
  pnpm build || { echo "❌ build 失败"; exit 1; }
fi

echo "▶ 运行 UI 回归 (端口 $PORT ) …"
# bash 3.2（macOS 自带）在 set -u 下把空数组当未定义变量，故用这个展开写法
pnpm exec playwright test ${GREP_ARGS[@]+"${GREP_ARGS[@]}"}
STATUS=$?

rm -f "$E2E_DB" "$E2E_DB-wal" "$E2E_DB-shm"
exit $STATUS
