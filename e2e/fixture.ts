import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';

/**
 * 自费路径 UI 回归的公共装置。
 *
 * 【为什么上游全靠打桩】自费模式是**浏览器直连上游**（`lib/agent/ownKey/driver/loopDriver.ts`），
 * 真打模型意味着同一句话每次答得都不一样 —— 那不是回归测试，是掷骰子。
 * 请求停在 `page.route`，所以 Key 用假串即可，**永不出网**。
 */

/** 种子管理员（`prisma/seed.ts`）；跑在 dev.db 的副本上，登录不会污染开发数据 */
export const SEED_ACCOUNT = { email: 'suhua@admin.dev', password: 'admin123' };

/** 故意用不存在的域名：万一打桩失效，请求会直接失败，而不是真发出去烧钱 */
const STUB_BASE_URL = 'https://api.deepseek.stub/v1';
const STUB_MODEL = 'deepseek-chat';
const STUB_API_KEY = 'sk-e2e-stub';

/** 划词浮钮只接受 1~500 字（见 `AskSelectionPopover`）；取中间一段，别贴边 */
const MIN_SELECTABLE_CHARS = 10;
const MAX_SELECTABLE_CHARS = 400;

/** 自绑 Key 的存储键（唯一来源：`src/lib/ask/ownKey.ts` 的 STORAGE_KEYS） */
const OWN_KEY_STORAGE = {
  remember: 'suhua.ask.llm.remember',
  baseUrl: 'suhua.ask.llm.baseUrl',
  model: 'suhua.ask.llm.model',
  apiKey: 'suhua.ask.llm.apiKey',
} as const;

/** 打桩要喂给 UI 的三样东西：一次工具调用、一段思考、一段回答 */
export interface UpstreamPlan {
  /** 交给 `read_article_section` 的小节标题；传页面上真实存在的标题即命中 */
  toolHeading: string;
  reasoningText: string;
  answerText: string;
}

function sseFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

const SSE_DONE = 'data: [DONE]\n\n';

/** 线性等待；不写 `new Promise(resolve => …)` 那种回调嵌套 */
function waitForDelay(milliseconds: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, milliseconds);
  return promise;
}

/**
 * 首轮：思考增量 + 一次工具调用。
 *
 * `arguments` 故意拆成两片 —— 解析器按 `index` 累加字符串再整体 `JSON.parse`，
 * 那是整条链路里最容易写错的一段（见 `src/agent/upstream/sse.ts` 注释）。
 */
function firstCallFrames(plan: UpstreamPlan): string {
  const argumentJson = JSON.stringify({ heading: plan.toolHeading });
  const splitAt = Math.max(1, Math.floor(argumentJson.length / 2));

  return [
    sseFrame({ choices: [{ delta: { reasoning_content: plan.reasoningText } }] }),
    sseFrame({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_e2e_1',
                type: 'function',
                function: { name: 'read_article_section', arguments: argumentJson.slice(0, splitAt) },
              },
            ],
          },
        },
      ],
    }),
    sseFrame({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argumentJson.slice(splitAt) } }] } }],
    }),
    sseFrame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
    SSE_DONE,
  ].join('');
}

/** 工具执行之后的轮次：正文分片 + 结束原因 + 单独的 usage 帧（该帧 `choices` 为空） */
function followUpCallFrames(plan: UpstreamPlan): string {
  const head = plan.answerText.slice(0, 6);
  const tail = plan.answerText.slice(6);

  return [
    sseFrame({ choices: [{ delta: { content: head } }] }),
    sseFrame({ choices: [{ delta: { content: tail } }] }),
    sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    sseFrame({
      choices: [],
      usage: { prompt_tokens: 1200, completion_tokens: 48, total_tokens: 1248, prompt_cache_hit_tokens: 900 },
    }),
    SSE_DONE,
  ].join('');
}

/**
 * 拦住浏览器直连的上游，按「首次 / 后续」两态回放固定帧序列。
 *
 * `responseDelayMs` 用来把界面钉在「生成中」：只有响应还没到，才谈得上测「停止生成」。
 */
export async function stubUpstream(
  page: Page,
  plan: UpstreamPlan,
  options: { responseDelayMs?: number } = {},
): Promise<void> {
  let requestCount = 0;

  await page.route('**/chat/completions', async (route) => {
    requestCount += 1;
    const body = requestCount === 1 ? firstCallFrames(plan) : followUpCallFrames(plan);

    if (options.responseDelayMs) {
      await waitForDelay(options.responseDelayMs);
    }

    try {
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        body,
      });
    } catch {
      // 用例主动点了「停止生成」，请求已被取消 —— 这正是被测行为，不是失败
    }
  });
}

/** 自绑 Key 的可覆盖项；不传则用打桩端点 */
export interface OwnKeySeed {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

/** 预置自绑 Key 配置：绕过手填表单，让「已处于自费模式」成为确定前提 */
export async function seedOwnKey(context: BrowserContext, seed: OwnKeySeed = {}): Promise<void> {
  await context.addInitScript(
    (keys) => {
      window.localStorage.setItem(keys.remember, 'true');
      window.localStorage.setItem(keys.baseUrl, keys.baseUrlValue);
      window.localStorage.setItem(keys.model, keys.modelValue);
      window.localStorage.setItem(keys.apiKey, keys.apiKeyValue);
    },
    {
      ...OWN_KEY_STORAGE,
      baseUrlValue: seed.baseUrl ?? STUB_BASE_URL,
      modelValue: seed.model ?? STUB_MODEL,
      apiKeyValue: seed.apiKey ?? STUB_API_KEY,
    },
  );
}

/** 走真实登录接口拿会话 Cookie（`page.request` 与浏览器共享 cookie jar） */
export async function loginAsSeedUser(page: Page): Promise<void> {
  // 显式超时：默认值会把整个 hook 的预算吃光，失败时只剩一句「hook 超时」，看不出卡在哪
  const response = await page.request.post('/api/auth/login', { data: SEED_ACCOUNT, timeout: 15_000 });
  expect(response.ok(), `种子账号登录失败：${response.status()} ${await response.text()}`).toBeTruthy();
}

/**
 * 挑内容最长的已发布文章当靶子：列表第一篇常是几字草稿（实测首篇正文只有 7 字），划不出词也点不到
 * 小节；写死 slug 又会在换库后失效。用 `node:sqlite` 直读副本而非 Prisma —— 后者的生成客户端是
 * ESM（`import.meta`），装不进 Playwright 的 CJS 变换。
 */
function findRichestArticleSlug(): string {
  const databasePath = process.env.DATABASE_URL?.replace(/^file:/, '');
  if (!databasePath) {
    throw new Error('DATABASE_URL 未设置；请用 pnpm e2e:ui 跑，它会把副本库的绝对路径导进去');
  }

  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = database
      .prepare('SELECT slug, content FROM Article WHERE published = 1')
      .all() as Array<{ slug: string; content: string }>;
    if (rows.length === 0) throw new Error('e2e 测试库里没有已发布文章');
    return rows.reduce((longest, row) => (row.content.length > longest.content.length ? row : longest)).slug;
  } finally {
    database.close();
  }
}

/** 打开靶子文章，返回页面上第一个真实存在的小节标题（没有则空串） */
export async function openRichestArticle(page: Page): Promise<string> {
  await page.goto(`/articles/${findRichestArticleSlug()}`);
  await expect(page.locator('article')).toBeVisible();

  const heading = page.locator('article h1, article h2, article h3').first();
  if ((await heading.count()) === 0) return '';
  return ((await heading.textContent()) ?? '').trim();
}

/**
 * 在正文里真的拖一次鼠标划线（而不是用脚本塞 Selection）。
 *
 * 浮钮挂在 `selectionchange` 上，只有真实选区才能证明这条接线是通的。
 */
export async function selectTextInArticle(page: Page): Promise<string> {
  const paragraphs = page.locator('article p');
  const paragraphCount = await paragraphs.count();

  let target = page.locator('article').first();
  for (let index = 0; index < paragraphCount; index += 1) {
    const candidate = paragraphs.nth(index);
    const text = ((await candidate.textContent()) ?? '').trim();
    // 太短划不出东西、太长会被浮钮的长度上限拒掉，所以取中间那一段
    if (text.length >= MIN_SELECTABLE_CHARS && text.length <= MAX_SELECTABLE_CHARS) {
      target = candidate;
      break;
    }
  }

  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('找不到可划线的正文元素');

  const middleY = box.y + box.height / 2;
  await page.mouse.move(box.x + 2, middleY);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, middleY, { steps: 12 });
  await page.mouse.up();

  return (await page.evaluate(() => window.getSelection()?.toString() ?? '')).trim();
}

/** 划词并打开弹窗，停在「可以提问」那一态（第二组用例的公共前置） */
export async function openAskDialog(page: Page): Promise<void> {
  const selected = await selectTextInArticle(page);
  expect(selected.length, '划线没有选中任何文字').toBeGreaterThan(0);
  await page.getByRole('button', { name: '问一问' }).click();
  await expect(page.getByText('问一问 基于选中内容进行提问')).toBeVisible();
}

/** 输入问题并点发送 */
export async function askQuestion(page: Page, question: string): Promise<void> {
  await page.getByPlaceholder(/使用私有 Key/).fill(question);
  await page.getByRole('button', { name: '发送' }).click();
}

export const test = base;
export { expect };
