import { askQuestion, expect, loginAsSeedUser, openAskDialog, openRichestArticle, seedOwnKey, stubUpstream, test } from '../fixture';

/**
 * 自费路径主干：选中文字 → 划词浮钮 → 弹窗 → 自绑 Key 面板 → 提问 → 流式渲染。
 *
 * 断言分层：能用 Playwright 原生 `expect` 判的一律不用 `aiAssert`；
 * 这里全是 DOM 可判的事，所以本文件**不调 Midscene 的模型**。
 */
test.describe('@ask 自费路径主干', () => {
  test.beforeEach(async ({ page, context }) => {
    await seedOwnKey(context);
    await loginAsSeedUser(page);
  });

  test('划词到流式渲染的完整链路', async ({ page }) => {
    const heading = await openRichestArticle(page);
    await stubUpstream(page, {
      toolHeading: heading,
      reasoningText: '先读一眼这段正文所属的小节。',
      answerText: 'E2E-STUB 这段正文讲的是划词问答的入口。',
    });

    // ① 划词浮钮 + ② 弹窗（两步的可见性断言都在 openAskDialog 里）
    await openAskDialog(page);
    await expect(page.getByText('自绑 Key 模式')).toBeVisible();

    // ② 自绑 Key 面板：按钮是 toggle，切两次即开→关
    const panelToggle = page.getByRole('button', { name: '配置 Key' });
    await panelToggle.click();
    await expect(page.getByText('备用模型 (Fallback)')).toBeVisible();
    await panelToggle.click();
    await expect(page.getByText('备用模型 (Fallback)')).toBeHidden();

    // ③ 提问 → 流式渲染（答案 / 思考块 / 工具块）
    await askQuestion(page, '这段在讲什么？');

    await expect(page.getByText('E2E-STUB', { exact: false })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: /思考过程/ })).toBeVisible();
    await expect(page.getByText('读取文章小节')).toBeVisible();
  });
});
