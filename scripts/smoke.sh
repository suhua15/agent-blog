#!/usr/bin/env bash
# ============================================================
# suhua.site 冒烟测试（可重放）— scripts/smoke.sh
#
# 端到端验证 P2 认证 + P3 评论的接口行为：权限边界（401/403）、
# 输入校验（空/超 500 字/不存在/非法状态）、状态机
# （pending→pub→denied→删除）、前台显隐、XSS 原文存储、登录态。
#
# 用法：
#   ./scripts/smoke.sh             # 重建 smoke.db + build + 起服务 + 全量检查
#   ./scripts/smoke.sh --no-build  # 复用现有 .next 产物，只跑检查（省 build）
#   PORT=3137 ./scripts/smoke.sh   # 自定义端口（默认 3137）
#
# 隔离：用独立 prisma/smoke.db（DATABASE_URL 覆盖），每次重建、退出自动
# 清理——绝不污染开发库 prisma/dev.db。exit code = 0 表示全部通过。
# ============================================================
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="${PORT:-3137}"
BASE="http://127.0.0.1:$PORT"
SMOKE_DB="$ROOT/prisma/smoke.db"
export DATABASE_URL="file:$SMOKE_DB"

TMP="$(mktemp -d)"
JAR_USER="$TMP/user.jar"
JAR_ADMIN="$TMP/admin.jar"
SERVER_PID=""
PASS=0
FAIL=0
FAILED=()

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  rm -rf "$TMP"
  rm -f "$SMOKE_DB" "$SMOKE_DB-journal" "$SMOKE_DB-wal" "$SMOKE_DB-shm"
}
trap cleanup EXIT

say() { printf '%s\n' "$*"; }
ok()  { PASS=$((PASS + 1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); FAILED+=("$1"); printf '  \033[31m✗ %s\033[0m\n' "$1"; }

# req METHOD URL [data] [jar] → 设置全局 BODY 与 CODE（jar 用于带 cookie）
req() {
  local m="$1" u="$2" d="${3:-}" jar="${4:-}"
  local out
  local args=(-s -w $'\n%{http_code}' -X "$m")
  [ -n "$jar" ] && args+=(-b "$jar" -c "$jar")
  if [ -n "$d" ]; then
    out="$(curl "${args[@]}" -H 'Content-Type: application/json' -d "$d" "$BASE$u")"
  else
    out="$(curl "${args[@]}" "$BASE$u")"
  fi
  CODE="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
}

# 注意：bad 消息一律用 ASCII 分隔，勿让多字节字符紧跟 $var（macOS bash 3.2 会误解析变量名 → "unbound variable"）
check_status() { # name expected_code — 断言上次 req 的 HTTP 状态
  local name="$1" want="$2"
  if [ "$CODE" = "$want" ]; then ok "$name"; else bad "$name | want=$want got=$CODE | $BODY"; fi
}
check_contains() { # name needle
  if [[ "$BODY" == *"$2"* ]]; then ok "$1"; else bad "$1 | missing '$2' | $BODY"; fi
}
check_lacks() { # name needle
  if [[ "$BODY" != *"$2"* ]]; then ok "$1"; else bad "$1 | should-not-contain '$2' | $BODY"; fi
}

# 从最近一次 req 的 BODY 里取第一个 "id" 值（BSD sed 贪婪匹配不可靠，用 grep -o）
first_id() { printf '%s' "$BODY" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4; }

# ---------- 0. 端口 / 建库 / 构建 ----------
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  say "❌ 端口 $PORT 已被占用，请换端口：PORT=xxxx ./scripts/smoke.sh"
  exit 1
fi

rm -f "$SMOKE_DB" "$SMOKE_DB-journal" "$SMOKE_DB-wal" "$SMOKE_DB-shm"
say "▶ 重建测试库并播种（smoke.db）…"
pnpm prisma migrate deploy >/dev/null 2>&1 || { say "❌ migrate deploy 失败"; exit 1; }
pnpm prisma db seed >/dev/null 2>&1 || { say "❌ db seed 失败"; exit 1; }

if [[ "${1:-}" == "--no-build" || "${SMOKE_NO_BUILD:-0}" == "1" ]]; then
  say "ℹ 跳过 build（复用现有 .next 产物）"
else
  say "▶ 生产构建…"
  if ! pnpm build >"$TMP/build.log" 2>&1; then
    say "❌ build 失败，日志见下："
    tail -40 "$TMP/build.log"
    exit 1
  fi
fi

ARTICLE_ID="$(npx tsx -e 'import { PrismaClient } from "./src/generated/prisma/client";
const p = new PrismaClient();
(async () => { const x = await p.article.findFirst({ select: { id: true } }); console.log(x ? x.id : ""); await p.$disconnect(); })();' 2>/dev/null)"
if [ -z "$ARTICLE_ID" ]; then say "❌ 取不到文章 id"; exit 1; fi

say "▶ 启动生产服务器 :$PORT …"
pnpm exec next start -p "$PORT" >"$TMP/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do
  curl -sf "$BASE/login" >/dev/null 2>&1 && break
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    say "❌ 服务器提前退出："; tail -30 "$TMP/server.log"; exit 1
  fi
  sleep 0.5
done
curl -sf "$BASE/login" >/dev/null 2>&1 || { say "❌ 服务器未就绪："; tail -30 "$TMP/server.log"; exit 1; }

# ---------- 1. 公开读取 ----------
say "== 公开评论读取 =="
req GET "/api/comments?articleId=$ARTICLE_ID"
check_status "GET 评论列表 → 200" 200
check_lacks "初始库无评论" "smoke-user"

# ---------- 2. 认证与校验 ----------
say "== 认证与校验 =="
req POST "/api/comments" "{\"articleId\":\"$ARTICLE_ID\",\"content\":\"hi\"}"
check_status "POST 未登录 → 401" 401

req POST "/api/auth/register" '{"name":"smoke-user","email":"smoke@test.dev","password":"pass1234"}'
check_status "注册普通用户 → 200" 200

req POST "/api/auth/login" '{"email":"smoke@test.dev","password":"pass1234"}' "$JAR_USER"
check_status "用户登录 → 200" 200

req POST "/api/comments" "{\"articleId\":\"$ARTICLE_ID\",\"content\":\"你好，P3 冒烟 <script>alert(1)</script>\"}" "$JAR_USER"
check_status "用户发评论 → 201" 201
check_contains "新评论为 pending" '"status":"pending"'
COMMENT_ID="$(first_id)"
[ -n "$COMMENT_ID" ] || { say "❌ 解析不到评论 id：$BODY"; exit 1; }

req POST "/api/comments" "{\"articleId\":\"$ARTICLE_ID\",\"content\":\"   \"}" "$JAR_USER"
check_status "空内容 → 400" 400

LONG="$(printf 'a%.0s' $(seq 1 501))"
req POST "/api/comments" "{\"articleId\":\"$ARTICLE_ID\",\"content\":\"$LONG\"}" "$JAR_USER"
check_status "超 500 字 → 400" 400

req POST "/api/comments" '{"articleId":"no-such-article","content":"x"}' "$JAR_USER"
check_status "不存在的文章 → 404" 404

req GET "/api/auth/me" "" "$JAR_USER"
check_contains "me 返回当前用户" "smoke@test.dev"

# ---------- 3. 权限边界 ----------
say "== 权限边界 =="
req GET "/api/admin/comments" "" "$JAR_USER"
check_status "普通用户访问管理列表 → 403" 403

req GET "/api/admin/comments"
check_status "未登录访问管理列表 → 401" 401

# ---------- 4. 管理员审核闭环 ----------
say "== 管理员审核闭环 =="
req POST "/api/auth/login" '{"email":"suhua@admin.dev","password":"admin123"}' "$JAR_ADMIN"
check_status "admin 登录 → 200" 200

req GET "/api/admin/comments" "" "$JAR_ADMIN"
check_status "admin 列表 → 200" 200
check_contains "列表含新评论" "$COMMENT_ID"
check_contains "列表含文章引用" '"slug"'

req PATCH "/api/admin/comments/$COMMENT_ID" '{"status":"pub"}' "$JAR_ADMIN"
check_status "审核通过 → 200" 200

req GET "/api/comments?articleId=$ARTICLE_ID" "" "$JAR_USER"
check_contains "前台显示为 pub" '"status":"pub"'

req PATCH "/api/admin/comments/$COMMENT_ID" '{"status":"denied"}' "$JAR_ADMIN"
check_status "拒绝 → 200" 200

req GET "/api/comments?articleId=$ARTICLE_ID" "" "$JAR_USER"
check_lacks "前台隐藏 denied 评论" "$COMMENT_ID"

req PATCH "/api/admin/comments/$COMMENT_ID" '{"status":"banana"}' "$JAR_ADMIN"
check_status "非法状态 → 400" 400

req DELETE "/api/admin/comments/$COMMENT_ID" "" "$JAR_ADMIN"
check_status "删除 → 200" 200

req GET "/api/comments?articleId=$ARTICLE_ID" "" "$JAR_USER"
check_lacks "删除后前台消失" "$COMMENT_ID"

# ---------- 4b. 文章管理（P4） ----------
say "== 文章管理 =="
req GET "/api/admin/articles" "" "$JAR_ADMIN"
check_status "admin 文章列表 → 200" 200
check_contains "列表含种子文章" "rust-rewrite"

req GET "/api/admin/articles" "" "$JAR_USER"
check_status "普通用户访问文章管理 → 403" 403

req POST "/api/admin/articles" '{"title":"冒烟草稿","slug":"smoke-draft","content":"# 冒烟正文","published":false,"tags":["冒烟标签"]}' "$JAR_ADMIN"
check_status "创建草稿 → 201" 201
SMOKE_ARTICLE_ID="$(first_id)"
[ -n "$SMOKE_ARTICLE_ID" ] || { say "❌ 解析不到文章 id：$BODY"; exit 1; }

req POST "/api/admin/articles" '{"title":"重复","slug":"smoke-draft","published":false,"tags":[]}' "$JAR_ADMIN"
check_status "重复 slug → 400" 400

req GET "/api/admin/articles/$SMOKE_ARTICLE_ID" "" "$JAR_ADMIN"
check_status "单篇读取 → 200" 200
check_contains "单篇含正文" "冒烟正文"

req PATCH "/api/admin/articles/$SMOKE_ARTICLE_ID" '{"title":"冒烟已发布","published":true,"tags":["rust","冒烟标签"]}' "$JAR_ADMIN"
check_status "发布草稿（含tags）→ 200" 200

req DELETE "/api/admin/articles/$SMOKE_ARTICLE_ID" "" "$JAR_ADMIN"
check_status "删除文章 → 200" 200

# ---------- 4c. 标签管理（P4） ----------
say "== 标签管理 =="
req GET "/api/admin/tags" "" "$JAR_ADMIN"
check_status "admin 标签列表 → 200" 200
check_contains "列表含种子标签" "rust"

req POST "/api/admin/tags" '{"name":"冒烟新标签"}' "$JAR_ADMIN"
check_status "新建标签 → 201" 201
SMOKE_TAG_ID="$(first_id)"
[ -n "$SMOKE_TAG_ID" ] || { say "❌ 解析不到标签 id：$BODY"; exit 1; }

req POST "/api/admin/tags" '{"name":"rust"}' "$JAR_ADMIN"
check_status "重复标签 → 400" 400

req PATCH "/api/admin/tags/$SMOKE_TAG_ID" '{"name":"冒烟改名"}' "$JAR_ADMIN"
check_status "重命名标签 → 200" 200

req PATCH "/api/admin/tags/$SMOKE_TAG_ID" '{"name":"rust"}' "$JAR_ADMIN"
check_status "改名撞已有标签 → 400" 400

req DELETE "/api/admin/tags/$SMOKE_TAG_ID" "" "$JAR_ADMIN"
check_status "删除标签 → 200" 200

# ---------- 4d. 用户管理（P4） ----------
say "== 用户管理 =="
req GET "/api/admin/users" "" "$JAR_ADMIN"
check_status "admin 用户列表 → 200" 200
check_contains "列表含管理员" "suhua@admin.dev"
check_contains "列表含注册用户" "smoke@test.dev"

req GET "/api/admin/users" "" "$JAR_USER"
check_status "普通用户访问用户管理列表 → 403" 403

# 获取普通用户的 id
USER_ID="$(printf '%s' "$BODY" | grep -o '{"id":"[^"]*","name":"smoke-user"' | head -1 | cut -d'"' -f4)"
if [ -z "$USER_ID" ]; then
  # 重新从管理员视角解析 smoke-user 的 id
  req GET "/api/admin/users" "" "$JAR_ADMIN"
  USER_ID="$(printf '%s' "$BODY" | grep -o '{"id":"[^"]*","name":"smoke-user"' | head -1 | cut -d'"' -f4)"
fi
[ -n "$USER_ID" ] || { say "❌ 解析不到 smoke-user 用户 id：$BODY"; exit 1; }

# 获取管理员自己的 id
ADMIN_ID="$(printf '%s' "$BODY" | grep -o '{"id":"[^"]*","name":"suhua"' | head -1 | cut -d'"' -f4)"
[ -n "$ADMIN_ID" ] || { say "❌ 解析不到 admin 用户 id：$BODY"; exit 1; }

# 管理员尝试封禁自身 → 400
req PATCH "/api/admin/users/$ADMIN_ID" '{"banned":true}' "$JAR_ADMIN"
check_status "管理员自我封禁 → 400" 400

# 封禁普通用户（指定 3天 与自定义理由）→ 200
req PATCH "/api/admin/users/$USER_ID" '{"banned":true,"duration":"3d","reason":"测试封禁理由"}' "$JAR_ADMIN"
check_status "封禁用户（3天+理由）→ 200" 200

# 封禁后普通用户会话失效，访问 me → null
req GET "/api/auth/me" "" "$JAR_USER"
check_status "封禁后访问 me → 200" 200
check_contains "封禁后 me 为 null" '{"user":null}'

# 解除封禁 → 200
req PATCH "/api/admin/users/$USER_ID" '{"banned":false}' "$JAR_ADMIN"
check_status "解除封禁 → 200" 200

# ---------- 5. 摘要 ----------
say ""
say "=================================="
say "通过 $PASS 项 / 失败 $FAIL 项"
if [ "$FAIL" -gt 0 ]; then
  printf '失败项：\n'
  for f in "${FAILED[@]}"; do printf '  - %s\n' "$f"; done
  exit 1
fi
say "全部通过 ✔"
