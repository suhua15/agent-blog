// 线上发版：迁移 → prisma generate → 停应用 → 构建 → 拉起。
// generate 不能省：客户端产物在 src/generated/prisma（gitignore），migrate deploy 不生成；见 docs/topics/部署与运维 §4.4。
// 构建前必须停应用：next build 开工就清空 .next，旧版本只剩内存里的模块可用（静态资源 500），失败后重启起不来。

import { execSync, spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';

const APP_NAME = 'agent-blog';
const ECOSYSTEM = 'ecosystem.config.js';
const MIGRATE_STATUS = 'pnpm exec prisma migrate status';
const DEPLOY_LOG_PATH = '/tmp/agent-blog-deploy.log';

/** 执行命令并直通输出；失败抛错。 */
function run(command) {
  execSync(command, { stdio: 'inherit' });
}

/** 执行命令并直通输出；只回成败，不抛错。 */
function succeeded(command) {
  try {
    run(command);
    return true;
  } catch {
    return false;
  }
}

/** 停应用后迁移，返回是否成功；失败时先把旧版本拉起来。 */
function migrateWithProcessStopped() {
  console.log('[deploy] 有待应用迁移：停进程 → 迁移');
  succeeded(`pm2 stop ${APP_NAME}`);
  if (succeeded('pnpm prisma:migrate')) return true;
  run(`pm2 start ${ECOSYSTEM}`);
  return false;
}

/** 停应用、构建、成功后拉起；构建失败时 .next 已清空，应用只能保持停止。 */
function buildWithProcessStopped() {
  succeeded(`pm2 stop ${APP_NAME}`);
  try {
    run('pnpm build:server');
  } catch {
    console.error('[deploy] 构建失败：next build 已清空 .next，应用保持停止；修复后重跑 pnpm deploy:server');
    process.exit(1);
  }
  run(`pm2 start ${ECOSYSTEM}`);
}

/** 构建前释放 VS Code Remote 的内存（扩展宿主 / 语言服务 / SQLite 客户端都在里面）。 */
function releaseVSCodeMemory() {
  try {
    execSync('pkill -f vscode-server', { stdio: 'ignore' });
  } catch {
    // 没有 VS Code 进程：pkill 退出码为 1，继续构建
  }
  execSync('sleep 2');
}

/**
 * 在 VS Code 集成终端里执行时转到后台。
 *
 * 停 VS Code 会把当前终端一起 SIGHUP，前台跑构建会跟着死。
 */
function relaunchDetachedIfInVSCode() {
  if (process.env.DEPLOY_DETACHED === '1') return false;
  if (!process.env.VSCODE_IPC_HOOK_CLI && process.env.TERM_PROGRAM !== 'vscode') return false;

  const logFd = openSync(DEPLOY_LOG_PATH, 'w');
  spawn(process.execPath, [process.argv[1], ...process.argv.slice(2)], {
    cwd: process.cwd(),
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: { ...process.env, DEPLOY_DETACHED: '1' },
  }).unref();
  closeSync(logFd);

  console.log(`[deploy] 在 VS Code 终端里执行：部署已转到后台，日志 ${DEPLOY_LOG_PATH}`);
  console.log('[deploy] 停 VS Code 会断开当前终端；重连后用普通 SSH 查看：');
  console.log(`[deploy]   tail -f ${DEPLOY_LOG_PATH}`);
  return true;
}

function main() {
  if (relaunchDetachedIfInVSCode()) return;

  if (succeeded(MIGRATE_STATUS)) {
    console.log('[deploy] 无待应用迁移');
  } else if (!migrateWithProcessStopped()) {
    console.error('[deploy] 迁移失败：旧版本已恢复运行，未构建');
    process.exit(1);
  }

  run('pnpm exec prisma generate');
  releaseVSCodeMemory();
  buildWithProcessStopped();
  console.log('[deploy] 发版完成');
}

try {
  main();
} catch (error) {
  console.error(`[deploy] 中止：${error.message}`);
  process.exit(1);
}
