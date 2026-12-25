# 部署与运维

> **本专题是「部署与运维」的唯一出处。** 2026-10-08 收敛：部署方案、SQLite 运行参数、PM2 进程模型、服务器与 Nginx、备份与加固、扩容决策 —— **全部在此**；其它文档只留一行引用。
> 关联：架构与现状 [`../项目架构与现状.md`](../项目架构与现状.md)；SQLite 读侧踩坑 [`../踩坑记录/04-数据库.md`](../踩坑记录/04-数据库.md)；常驻准则 [`AGENTS.md`](../../../AGENTS.md)。
>
> **落档时间**：2026-10-08（逐项回源码核对）；2026-10-18 部署后同步为线上实际。
> **线上现状（参考示例）**：单机 2 核 2G Linux 服务器（示例路径 `/path/to/agent-blog`），**未使用宝塔**：系统 Nginx + certbot（Let's Encrypt，`certbot-renew.timer`）+ PM2（`ecosystem.config.js` 已入库，fork 单实例）+ SQLite(WAL)。低内存机器下 `next build`（Turbopack）会被 OOM Killer 杀，**构建必须用 `pnpm build:server`**（webpack + 1024MB 堆上限），构建前关掉开发工具远端进程并按 §4.4 调整 swap 策略。带 **【欠账】** 的项 = 文档写明了但代码里没有。

---

## 0. 怎么读这篇

| 你要做什么 | 读哪节 |
|---|---|
| 看清部署形态与选型理由 | §1 §2 |
| 搞懂 SQLite 并发、WAL、备份 | §3 |
| 定连接池开几个（`connection_limit`） | [`连接池配置说明.md`](连接池配置说明.md)（2 核机 ⇒ 取 1） |
| 纠结 PM2 开几个进程 / 要写 `ecosystem.config.js` | §4 |
| 上线：Nginx、加固、密钥 | §5 |
| 做数据库备份 | §6 |
| 预判线上先崩在哪、算服务器成本、判断瓶颈 | §7.1 – §7.3 |
| 真要动手扩容 | §7.4 §7.5 |
| 只想知道哪些坑还没补 | §8 |

---

## 1. 部署形态（已实施，2026-10-18）

**现状形态**：一个 Next.js 应用承载 **前台页面 + `/api/*` + 后台**；SQLite + Prisma 作数据源；**PM2 管进程 + 系统 Nginx 反代 + 单机 2 核 2G**（未装宝塔）。**不用 Vercel / EdgeOne。**

| 项 | 内容 |
|---|---|
| 进程管理 | PM2，`instances: 1` + `exec_mode: 'fork'`；配置文件 `ecosystem.config.js`（见 §4.3） |
| 反代 | 系统 Nginx，`proxy_pass http://127.0.0.1:3000`、`client_max_body_size 5m`（见 §5.3） |
| 数据库 | SQLite（WAL），文件在服务器本地 `prisma/prod.db` |
| 服务器 | 单机 **2 核 2G**（示例） |
| 备份 | cron 每日 04:00 `sqlite3 .backup`，**保留 7 份**（见 §6） |
| 网络 | 安全组只开放 **80 / 443 / 22** |
| 部署工具 | **pnpm 11**（`pnpm install --frozen-lockfile`；**勿用 `--prod`**，构建需要 devDependencies；**勿用 `npm ci`**，本仓无 `package-lock.json`） |
| 构建 | **`pnpm build:server`**（webpack + 1024MB 堆上限）；Turbopack 在 2G 上会被 OOM Killer 杀 |

**部署视图**：

```
                用户浏览器
                   │
                   ▼
          ┌──────────────────┐
          │ Nginx（系统包）   │  HTTPS / 反代 / 静态资源
          │ 80·443           │
          └────────┬─────────┘
                   │ /api/* 与页面
                   ▼
          ┌──────────────────┐
          │ Next.js (next start)│  PM2 守护
          │ App Router        │
          │ 页面 / API 路由    │
          └────────┬─────────┘
                   │ Prisma
                   ▼
          ┌──────────────────┐
          │ SQLite (prisma/prod.db) │  本机文件，定时备份
          └──────────────────┘
```

**请求链路**：公开页面（首页 / 归档 / 详情）走 SSG/ISR 预渲染、Nginx 可直接缓存静态；动态数据（评论列表、登录态）走服务端组件 + API 路由；后台 `/admin/*` 服务端渲染 + `src/proxy.ts` 权限拦截；**数据库只在本机访问，端口不对公网开放**。

✅ **【欠账 1】已闭合（2026-10-18）**：`ecosystem.config.js` 已入库并在线运行（§4.3）。

---

## 2. 选型理由（部署侧）

| 决策点 | 结论 | 理由 |
|---|---|---|
| 数据库 | **SQLite + Prisma ORM** | 单作者低并发足够；**零运维**；Prisma 抽象后可随时切 MySQL |
| 进程管理 | **PM2** | 2G 小机内存紧张（Docker 额外吃 100–200MB）；单应用无需编排；部署链路最短 |
| 服务器 | **自建单机 2 核 2G（系统 Nginx）** | 完全掌控、成本低；大陆节点需备案，香港免备案 |
| 部署平台 | **不用 Vercel / EdgeOne** | 自建服务器方案 |

**代价与后路**：SQLite **不能水平扩容**（一个文件）；但 Prisma 把「换数据库」抽象掉了 —— **真到写不动的那一天，用 Prisma 换掉 SQLite，而不是加进程。**

---

## 3. SQLite 并发与备份

### 3.1 三个最容易被混为一谈的词

| 词 | 指的是 | **不是**什么 |
|---|---|---|
| **单实例** | **应用进程**只有一个（PM2 一份 `next start`） | 不是在说 SQLite |
| **SQLite** | **嵌入式数据库**，数据库就是一个文件（+ `-wal` / `-shm`） | 不是一个数据库服务 |
| **单写者** | SQLite 的**写模型**：任一时刻只有一个写事务 | 不是「单读者」（读者是并发的） |

### 3.2 WAL：让读者并发，没让写者并发

| 日志模式 | 读 | 写 |
|---|---|---|
| 默认回滚日志 | 写者持锁时会**阻塞读者** | 一个写者 |
| **WAL（本项目）** | **多读者并发**，不被写者阻塞 | **仍然只有一个写者** |

四条必须记住的性质：

1. **写串行**：第二个并发写拿不到锁 → `SQLITE_BUSY` / `database is locked`。
2. **写事务吞吐由 fsync 决定**：SSD 上每秒几百到几千个**小事务**的量级；**把多条写塞进一个事务**就摊薄了这个开销。
3. **一个慢事务会拖住所有写** —— 比「总量」更容易先炸。
4. **WAL 靠 `-shm` 共享内存 → 多进程只能同机**；把库放在网络文件系统上多机共享是不合法的。

### 3.3 启用方式（`PRAGMA journal_mode` / `busy_timeout`）

**为什么**：SQLite 默认回滚日志模式下「写锁全库、读写互斥」—— 写者提交时要等已持 SHARED 的读者退场，
而它拿 EXCLUSIVE 的那段时间**新读者被挡**（双向耦合）。WAL 让读写互不阻塞，并把每次提交从
「建 journal + 多次 fsync + 写页 + fsync + 删 journal」压到「追加 WAL + 一次 fsync」⇒ 全库写锁持有时间变短。

**已实施（2026-10-13）**：`src/lib/prisma.ts` 单例初始化后跑一次，**只处理 `journal_mode`**：

```ts
// src/lib/prisma.ts —— 不 await：它只是「让后续写更便宜」的优化，不值得阻塞启动，失败也只 warn
const rows = await prisma.$queryRawUnsafe<Array<{ journal_mode: string }>>('PRAGMA journal_mode = WAL;');
console.log('[Prisma] journal_mode =', rows[0]?.journal_mode);
```

**三个必须知道的坑**（都是实测出来的，照原来的草稿抄会踩）：

1. ⚠️ **必须用 `$queryRawUnsafe`**：PRAGMA 会回一行结果，`$executeRawUnsafe` 直接抛 `P2010`
   （`Execute returned results, which is not allowed in SQLite`）—— 写在单例顶部会让应用**起不来**。
2. ⚠️ **`journal_mode` 是持久化设置**（写进 db 文件头）⇒ 一次即可；但**切换那一刻已经打开的连接会继续按旧模式跑**
   （实测：切完之后，同一进程里抢在切换前打开的那条连接仍报 `delete`，**新**连接才报 `wal`）。
   生产上这个窗口在启动期、没有请求，可忽略；`-wal`/`-shm` 两个临时文件已加进 `.gitignore`。
3. ⚠️ **`busy_timeout` 不要设**（原草稿那句「不写就是没有」是错的）：实测 Prisma 的 SQLite 连接**默认就是 5000ms**，
   而它是**连接级**设置 —— 池里的连接有多个（实测 6 条并发里至少有 2 条不同连接），
   启动时跑一次只覆盖**当下那一条**，所以「启动跑一次」对它无效，认默认值即可。

> 这个 5000ms 就是「等锁最多 5 秒然后报 `P1008`」的那条上限。**池子开几个、为什么它不能超过引擎的工作线程数** →
> [`连接池配置说明.md`](连接池配置说明.md)。

> `migrate` / `seed` 流程无需这个 pragma；写代码时 `prisma` 一律走 `src/lib/prisma.ts` 单例，别新建 client。
>
> ✅ **【欠账 2】已闭合（2026-10-13）**。核验（应回 `wal`，且 `prisma/dev.db-wal` 存在）：
>
> ```bash
> sqlite3 prisma/dev.db "PRAGMA journal_mode;"
> ```

**何时可不启用**：纯单用户自用、无访客并发时非必需；只要有访客写路径（评论 / 访问统计 / 问答），建议默认开启。

### 3.4 备份的连带约束

- WAL 生效后目录多出 `xxx.db-wal` 与 `xxx.db-shm` 两个临时文件 —— 可随会话重建，**禁止提交 git、禁止随备份直接拷贝**。
- **备份防漏**：WAL 未 checkpoint 时直接拷主文件会**丢最近写入**。备份前先 `PRAGMA wal_checkpoint(TRUNCATE);` 合并，或用 `sqlite3 blog.db ".backup backup.db"`（内部处理 WAL）。见 §6。

---

## 4. PM2 进程模型

### 4.1 多进程买到什么、买不到什么

| 多进程**买到** | 多进程**买不到** |
|---|---|
| 更多 CPU（解 SSR / 渲染的 CPU 瓶颈） | **写吞吐**（仍是单写者） |
| 更多并发连接（解 fd / 内存瓶颈） | **跨机扩展**（WAL 要共享内存，只能同机） |

**为什么不解写锁**：`instances: 4` 不会让写快 4 倍，只会让 4 个进程**抢同一把锁** —— 配了 `busy_timeout` 是**延迟尖刺**（输家等最多 5 秒），没配就**直接报错**（而按 §3.3 这条还没落地）。

**项目的既定答案**：`instances: 1`；**扩不动了换数据库，不是加进程。**

### 4.2 `exec_mode`：fork 与 cluster

| 模式 | 机制 | 端口 |
|---|---|---|
| **fork**（PM2 默认） | PM2 把脚本 spawn 成普通子进程；N 个实例 = N 个独立进程 | 各自一个端口 |
| **cluster** | PM2 用 Node 内置 `cluster` 模块；N 个 worker **共享同一个端口**（主进程接连接再分发） | **共用一个端口** |

**「cluster 1 实例」= 用 cluster 模式但只开 1 个 worker**。它唯一的意义是「留口子」—— 将来把 `instances` 调到 N 不用改 `exec_mode`；而在 **1 个实例下，cluster 与 fork 等价**（都是单进程），cluster 还多一个主进程包装。

> ⚠️ **文档曾自身不一致（2026-10-08 核对）**：架构图写「PM2 守护（**cluster 1 实例**）」，但 `ecosystem.config.js` 草案**只有 `instances: 1`、没写 `exec_mode`** → 实际是默认 **fork**。`instances: 1` 下两者等价，不算 bug；本专题统一按 **`instances: 1` + fork** 表述。

**两种多实例做法**（真要扩时）：

| 做法 | 配置 | 特点 |
|---|---|---|
| **PM2 cluster 模式** | `exec_mode: 'cluster', instances: 4` | 靠 Node `cluster` 模块**共享同一端口**（3000） |
| **多端口 + PM2 fork** | 起 4 个进程在 3000–3003 | 由 Nginx 分流，Nginx 掌握健康检查与权重 |

**前提**：进程必须**无状态**（不能有必须跨请求一致的内存态）。本项目会话 / 额度 / 事件都在库里，**满足**。

### 4.3 `ecosystem.config.js`（线上实际文件）

```js
module.exports = {
  apps: [{
    name: 'agent-blog',
    script: 'node_modules/next/dist/bin/next',
    args: 'start -p 3000',
    cwd: __dirname,
    instances: 1,
    exec_mode: 'fork',
    autorestart: true,
    max_memory_restart: '512M',
    time: true,
    env: { NODE_ENV: 'production' }
  }]
};
```

> 注意 `max_memory_restart: '512M'`：流式长连接堆积会让内存涨，PM2 到阈值会重启进程。

### 4.4 部署流程（线上实际命令）

```bash
cd /path/to/agent-blog
git pull
pnpm install --frozen-lockfile   # 依赖变化时；不要 --prod，构建需要 devDependencies
pnpm prisma:seed                 # 仅首次或需要种子时
pnpm deploy:server               # node scripts/deploy-server.mjs：迁移 → prisma generate → 停应用 → build:server → 启动
```

**游客问答的两个环境前置（2026-12-09 起）**：

- `.env` 必须有 `GUEST_IP_SECRET`（任意 32 字节随机串）；缺失时游客模式自动关闭（额度接口回 401），登录用户不受影响。
- 归属地词典 `data/geoip-regions.json`（约 6 MB，gitignore）：在本机跑 `pnpm exec tsx scripts/build-geo-regions.ts` 生成后 `scp` 到服务器的 `data/`。缺失或解析失败只让游客归属地为空，不影响问答；不需要重启以外的额外步骤。

⚠️ **低内存机器（示例 2G）构建注意事项**：构建前关掉常驻内存的开发工具远端进程（如 VS Code Remote 常驻约 770MB，否则会触发 OOM Killer，表现为 `Killed`）。`pnpm deploy:server` 会在 `build:server` 前自动执行 `pkill -f vscode-server`（等 2 秒）；命令若跑在 **VS Code 集成终端**里，脚本会先把部署转到后台（日志 `/tmp/agent-blog-deploy.log`）再停 VS Code —— 否则 pkill 会把部署进程一起杀掉。重连后请用普通 SSH `tail -f` 看进度，**部署期间不要用 VS Code 重连**。`pnpm build`（Turbopack）在 2G 内存机器上不可用。

⚠️ **低内存机器建议 `vm.swappiness` 设为 100**（`/etc/sysctl.conf`；`sysctl -w vm.swappiness=100` 立即生效）：默认 `20` 下内核几乎不换出匿名页，swap 充足时构建仍可能被 OOM Killer 杀掉。

`pnpm deploy:server`（`scripts/deploy-server.mjs`）四步，顺序不可换：`next build` 的 `generateStaticParams` 等预渲染阶段要查库，库没迁移会构建失败。

1. **迁移**：先 `prisma migrate status` 判有没有待应用的迁移；**有**才 `pm2 stop` → `prisma:migrate`（迁移要独占写锁，进程在跑会 `database is locked`）。迁移失败会先把旧版本拉起来再以退出码 1 中止，**不构建**；成功后应用保持停止，等构建完成再统一拉起。
2. **生成客户端**：`prisma generate`。客户端产物 `src/generated/prisma` 是 gitignore 的，`postinstall` 只在 `pnpm install` 时跑，`migrate deploy` 不生成 —— 漏了这步，库里有新列而类型里没有，构建会报 `Property 'xxx' does not exist on type 'ArticleUpdateInput'`。
3. **停应用 → 构建**：`next build` 开工就先清空 `.next`（`cleanDistDir` 默认 `true`，只留 `cache/dev/lock/trace`），旧版本此刻只剩内存里已加载的模块 —— 页面还能返回 200，但 `/_next/static/*` 的 CSS/JS 读磁盘全 **500**。因此构建前先 `pm2 stop`（顺带腾出约 200MB），再 `build:server`；构建失败时应用**保持停止**（`.next` 已不完整，重启也起不来），修复后重跑 `pnpm deploy:server`。
4. **拉起应用**：`pm2 start ecosystem.config.js`，只在构建成功后执行；随后自检页面与 `/_next/static/*`。

三条常见失败：

- `database is locked`：脚本已停 PM2，仍报就说明**机器上还有别的写者**（本地 `next dev`、手工 `sqlite3` 会话）→ 关掉后重跑。
- `P3005`（database schema is not empty）：线上库从未纳入迁移管理（没有 `_prisma_migrations` 表）→ 先用 `pnpm exec prisma migrate resolve --applied <每个历史迁移目录>` 基线化，再重跑。
- `Property '…' does not exist on type 'ArticleUpdateInput'` / 类型里少了库中已有的列：生成的客户端过期。`pnpm exec prisma generate` 后重跑 `pnpm deploy:server`（2026-10-30 因脚本缺这一步踩过）。

---

## 5. 上线：服务器、Nginx、加固、密钥

### 5.1 服务器

- 2 核 2G 单机即可满足单作者博客；按所在地区/平台完成域名解析与接入要求（大陆节点需备案，香港等节点免备案，可先上线后迁移）。
- 建议：先用调试节点验证 → 再绑定正式域名。

### 5.2 初始化（线上未用面板）

线上直接 `dnf install -y nginx` + `npm install -g pm2` + `corepack`/npm 装 pnpm，没有面板工具。

1. 安装 Nginx、Node.js（≥20）、PM2
2. 安全组放行 80 / 443 / 22

### 5.3 Nginx 反代（示例：`/etc/nginx/conf.d/agent-blog.conf`）

```nginx
upstream app_backend {
    server 127.0.0.1:3000;
}

server {
    listen 443 ssl;
    server_name suhua.site;
    # 证书由 certbot 管理

    # ⚠️ 流式问答这条路：必须关缓冲、放宽读超时
    location /api/ask/ {
        proxy_pass http://app_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_buffering off;      # 默认 on：Nginx 攒着，流式变「一次性吐完」
        proxy_cache off;
        proxy_read_timeout 300s;  # 默认 60s，而一次 run 最长 180s（判废线 210s）—— 不放开会切断
    }

    location / {
        proxy_pass http://app_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    client_max_body_size 5m;   # 限制上传
}
```

**多实例时**，把 `upstream` 展开为多个 `server`（见 §7.4）。

**两个必须处理的坑**：

| 坑 | 默认值 | 后果 | 处理 |
|---|---|---|---|
| **`proxy_buffering`** | `on` | 增量被 Nginx 攒着，「逐字吐」看起来像卡住 | `proxy_buffering off;`（应用侧也可发 `X-Accel-Buffering: no`） |
| **`proxy_read_timeout`** | **60s** | **把还在跑的流掐掉**，而墙钟允许 180s（判废线 210s） | 放到 `300s` |

**第三个必须处理的坑（应用侧读「来源 IP」）**：应用的限流（注册 / 登录 / 发信）按**来源 IP** 计数，取值口径是 **`x-forwarded-for` 的最右段**（`$proxy_add_x_forwarded_for` 把真实对端**追加在最后**；最左段是客户端可伪造的值）→ 退 `x-real-ip` → 都没有则**不限流并打一行 warn**。

- ⚠️ **前面一旦加 CDN / WAF**（Cloudflare 等），最右段会变成 **CDN 的 IP** ⇒ 所有访客共享一个限流桶 ⇒ **大面积误伤**。加 CDN 时必须同步改取值口径（从右往左跳过已知代理层）。
- ⚠️ 若把 `X-Forwarded-For` 误配成 `$http_x_forwarded_for`（直接透传客户端给的值），攻击者可任意伪造 IP ⇒ **IP 闸全废**。

### 5.4 服务器加固清单

- SSH：禁 root 密码登录 → 密钥登录、改端口、fail2ban
- 安全组只开放 80/443/22；**SQLite 不对外、无端口**
- Nginx：隐藏版本号、限请求体、按需接入 WAF
- HTTPS：Let's Encrypt 自动续期
- 系统安全更新定期执行

### 5.5 密钥与日志

- 所有密钥（`ASK_MODEL_SECRET` 等）放**环境变量**，`.env` 入 `.gitignore`；免费模型池的模型 Key 以密文入库，主密钥只在环境变量里 —— 部署机漏配它，后台存不进 Key、老密文也解不开
- **日志脱敏**：不打印密码 / 完整 token
- **Prisma 引擎二进制不要从本机拷到服务器**（`libquery_engine-*.node` 是平台专属），靠部署机的 `postinstall` 重新生成

---

## 6. 备份策略

- SQLite 开 WAL；用 `sqlite3 prisma/prod.db ".backup /backups/agent-blog/prod-$(date +%F).db"`（`.backup` 内部处理 WAL，无需手动 checkpoint）
- **线上实际（示例路径）**：cron 每日 04:00 备份到 `/backups/agent-blog/`，`-mtime +7` 清理旧文件，**保留 7 份**；可定期跑 `PRAGMA integrity_check` 核验
- **异地 / 对象存储备份尚未实施**（当前只在本机磁盘）
- **发布前手动快照一次**

---

## 7. 容量与瓶颈

### 7.1 涨 100 倍，先崩在哪

> ⚠️ 先修正一句容易说过头的话：**「先崩在单实例 + 单写者」是天花板，不是「必然先撞的点」。** 个人博客写入基数很小，100 倍之后**很可能仍远在 SQLite 能力之内**。它限制的是**扩容方式**（不能水平扩），**不是吞吐**。

准确说法：先崩在哪**取决于绝对写入率与连接数，必须实测**。更可能的先兆（按判断排序）：

| 序 | 先兆 | 表现 |
|---|---|---|
| 1 | **单进程的 CPU / 长连接** | 一次 run 最长挂 120 秒，单进程扛并发 |
| 2 | **某个慢写事务卡住写路径** | 「请求变慢」，而不是「SQLite 不行」 |
| 3 | **服务端工具端点争用** | 查库与写路径抢同一个文件 |
| 4 | **模型花费** | 额度内模型 token 花费线性涨 |

**结构性判断**：算力与模型花费都随调用量增长 —— 「涨 100 倍」加的不只是写并发与连接数，还有上游成本。

### 7.2 服务器自己要付的成本

除模型 token 外，服务器还有以下成本，且**随调用量线性涨**：

| 类别 | 具体 | 依据 / 备注 |
|---|---|---|
| **工具端点** | 检索、读文章要查库 → CPU + 数据库 | 已限流：检索 **50/日**、读文 **30/日**；单次超时 **3 秒** |
| **事件日志** | 每轮写一批事件行 | **只追加、无上限** → 吃写入 IOPS + 磁盘 + 备份 |
| **读路径** | 渲染会话 / 轨迹下发事件 | 吃带宽；单会话读取上限 **1000 步** 兜底 |
| **计数与配额** | 额度预扣 / 结算、工具计数 | 写路径 |
| **鉴权** | 每请求校验会话与所有权 | 读路径 |
| **进程本身** | 单实例 CPU / 内存 + Nginx 带宽 | —— |

**结构性判断（最重要）**：**服务端成本与「请求数」成正比，不与「token 数」成正比。**
→ 所以**工具端点和写入必须有闸**；模型花费另由额度与预算控制。这是两种成本，不能混谈。

### 7.3 怎么判断瓶颈

**瓶颈 = 负载上升时第一个饱和的资源**；加别的没用，只有加它有用。所以「先量」＝**别猜，先看哪里先满**。

**CPU 是瓶颈**：Node 的 JavaScript **跑在一条主线程上**，**一个进程 ≈ 一个核**。本项目现成的 CPU 热点 ——

- **登录 / 注册的 `bcrypt`**：`bcryptjs` 是纯 JS 实现（原生 `bcrypt` 走 libuv 线程池，它不走），对 cost 12 做 2¹² 次键扩展迭代；`src/lib/auth.ts` 的 `BCRYPT_COST = 12` 刻意就慢。
- **归档页 `?q=` 的服务端渲染**：用了 `searchParams` ⇒ 每请求都 SSR + 查库，没有预渲染可蹭（文章详情是 SSG，不在此列）。
- **长会话轨迹的 JSON 处理**：逐行 `JSON.parse` → 投影 → `JSON.stringify`，随会话长度线性变重。

症状：`top` 里那个 node 进程 **CPU 顶到一个核**，但**内存和磁盘都很闲**。

**HTTP连接是瓶颈**：每个没关掉的连接都占 **文件描述符 + 内存缓冲 + 进程内连接状态**。本项目的连接放大器 ——

- **流式问答是长连接**，一次 run 从开始到结束一直开着，**墙钟上限 120 秒**。
- keep-alive 连接常驻。

症状：`EMFILE`（打开文件过多）、内存持续上涨、新连接排队 / 超时。

### 7.4 扩容手段：多实例 + Nginx 反代

**多实例** = 同一个应用起多份，各占一个端口，共享同一个库：

```
                       ┌──→ 127.0.0.1:3000  (进程 1，核 1)
浏览器 → Nginx :443 ──┼──→ 127.0.0.1:3001  (进程 2，核 2)
                       ├──→ 127.0.0.1:3002  (进程 3，核 3)
                       └──→ 127.0.0.1:3003  (进程 4，核 4)
                                  ↓ 四份共用
                            prisma/prod.db  ← SQLite，仍是「一个写者」
```

**它解的是 CPU 与连接数，不解写锁。** 做法见 §4.2；Nginx 侧把 `upstream` 展开：

```nginx
upstream app_backend {
    server 127.0.0.1:3000;
    server 127.0.0.1:3001;
    server 127.0.0.1:3002;
    server 127.0.0.1:3003;
}
```

**副作用（容易忘）**：**`wal_checkpoint(TRUNCATE)` 更难保证「无活跃写者」** —— 备份流程正依赖它。实例越多，备份窗口越难静默。

### 7.5 扩容决策顺序（量什么 → 看什么 → 动什么）

**第一步：量**（先别动任何配置）

```bash
pm2 monit                                              # CPU / 内存
top -pid <node进程号>                                   # 是否顶到一个核
ss -tn state established '( sport = :3000 )' | wc -l    # 当前连接数
ulimit -n                                              # 每进程 fd 上限
autocannon -c 50 -d 20 http://localhost:3000/           # 压一下看延迟曲线
```

**第二步：按判据分流**（第三列 = **什么场景会走到这里**）

| 观测 | 瓶颈 | 什么场景会走到这里 | 解法 |
|---|---|---|---|
| CPU **顶满一个核** | CPU | 按「计算重在哪」分三类：<br>**① 单请求就重 —— 登录 / 注册的 `bcrypt`**：`bcryptjs`（纯 JS，不走 libuv 线程池）对 cost 12 做 **2¹² = 4096 次**键扩展迭代，登录的 `compare` 还要再算一遍；慢是它的功能。<br>**② 单请求轻、但不可缓存 —— 归档页 `?q=`**：用了 `searchParams` ⇒ **每请求都跑 React 服务端渲染** + Prisma 查询（列表 / 年份分组 / 分页），没有任何预渲染可蹭。<br>**③ 随数据量涨 —— 长会话轨迹下发**：逐行 `JSON.parse` 事件的 `data` → 投影成消息与轨迹 → `JSON.stringify` 整个响应；事件日志只追加、无上限，所以这条**随会话长度线性变重**。<br>⚠️ 文章详情是 **SSG**，正文 markdown 渲染花在构建期，**不在**这里 | **多实例**（+ Nginx 分流） |
| 连接数 / fd **触顶** | 连接 | **流式问答并发** —— 一条连接占满整轮（墙钟上限 **120 秒**）；再叠上各标签页的 keep-alive。经 Nginx 时机器上是**两条 socket**，而默认 `ulimit -n` 常见只有 1024 | **多实例**（或调 `ulimit -n`） |
| 两个都不忙，**请求还是慢** | **DB 写锁** | **写突刺叠加**：**每次页面导航一次 `POST /api/visits`**、每发布一条评论一次写、每轮问答一批 `AskSessionEvent` + 额度预扣 / 结算 —— 全落在**同一个单写者**上；再撞上**一个慢写事务**（后台批量操作、长会话一次写一大批）就会排队。WAL 下读不阻塞写，但**写与写互斥** | 多实例没用 → **换 Postgres / MySQL** |

> 三行是**互斥**的判据：命中哪一行，就用那一行的解法 —— 尤其别用「加进程」去治第三行。
>
> ⚠️ **同一个 CPU 行里还分叉**：多实例只治 ① ②（那是「把 CPU 摊到更多核」）；**③ 加进程没用** —— 它的问题是「一次要处理的数据太大」，解法是**少发**（读端点分页 / 日志内压缩），见 [`../划词问答agent/14-上下文压缩方案.md`](../划词问答agent/14-上下文压缩方案.md)。

**第三步：底线**

- **写路径是瓶颈时，加进程是反效果的** —— 写事务更长、锁排队更久。
- 换库是 Prisma 层面的**配置 + 迁移**，不是重写。
- **个人博客很可能一个都用不上。** 这套是「真发生时」的顺序；现在要知道的不是怎么配，而是**出问题时先看哪一个数**。

---

## 8. 欠账与必改项（一页速查）

**欠账（文档写了、代码里没有）**

| # | 项 | 状态 / 核验方式 |
|---|---|---|
| 1 | `ecosystem.config.js` | ✅ 已闭合（2026-10-18）：`ls ecosystem.config.js` |
| 2 | `PRAGMA journal_mode = WAL` | ✅ 已闭合（2026-10-13）：`grep -n 'PRAGMA' src/lib/prisma.ts` |

**必配 / 必做**

- **[必配]** Nginx：`proxy_buffering off` + `proxy_read_timeout 300s`（流式路径，见 §5.3）。
- **[必配]** 反代必须传 `X-Forwarded-For`（用 `$proxy_add_x_forwarded_for`，**不要**用 `$http_x_forwarded_for`）与 `X-Real-IP`；**加 CDN / WAF 之后要同步改应用的 IP 取值口径**（见 §5.3 第三个坑）。
- **[必做]** 备份前 `wal_checkpoint(TRUNCATE)`；`-wal` / `-shm` 不进 git、不直接拷（见 §3.4 / §6）。
- **[注意]** 多实例会压缩 `wal_checkpoint` 的静默窗口（见 §7.4）。

**一页结论**

1. 「单实例」= **应用进程**一个，不是 SQLite。
2. SQLite 单机场景是**标准解**，这个项目选它是**对的**；换库是 Prisma 一行的事。
3. WAL = **多读者 + 单写者**；写串行；吞吐由 fsync 决定；慢事务拖住所有写；**只能同机**。
4. **PM2 多进程不解写锁**，只解 CPU / 连接；失败模式是延迟尖刺或报错。
5. **100× 先崩在哪要实测**；它限制的是扩容方式，不是吞吐；算力与模型花费随调用量增长。
6. **服务端成本 ∝ 请求数，不 ∝ token 数** → 限流按请求，不按 token。
7. 扩容顺序：**先量 → CPU / 连接满就多实例 + Nginx → 写路径满就换库**。
