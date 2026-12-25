import { defineConfig } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 3138);
const baseURL = `http://127.0.0.1:${port}`;

/**
 * UI 回归（第二档验证）：发版前全量跑，平时按 `--grep` 分组跑。
 *
 * 它**不参与**日常秒级回路（那是 `pnpm lint` + `tsc --noEmit`）。
 * 上游模型请求一律由 `e2e/fixture.ts` 的 `page.route` 打桩，永不出网。
 */
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  retries: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['@midscene/web/playwright-reporter', { type: 'merged' }]],
  use: {
    baseURL,
    // 视口与像素比必须固定：不固定就做不到「同输入同输出」，视觉断言会随机红
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    // 用本机已装的 Chrome，不下 Playwright 的浏览器二进制
    channel: 'chrome',
    trace: 'retain-on-failure',
  },
  webServer: {
    // 构建与启动都由 scripts/e2e-ui.sh 负责（它先拷贝测试库副本再导出 DATABASE_URL）
    command: `pnpm exec next start -p ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
