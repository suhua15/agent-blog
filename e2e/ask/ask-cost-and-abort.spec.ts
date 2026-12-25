import {
  askQuestion,
  expect,
  loginAsSeedUser,
  openAskDialog,
  openRichestArticle,
  seedOwnKey,
  stubUpstream,
  test,
} from '../fixture';

const STUB_REASONING = '先读一眼这段正文所属的小节。';
const STUB_ANSWER = 'E2E-STUB 这段正文讲的是划词问答的入口。';

/** 同域第二组：费用明细面板与「停止生成」。 */
test.describe('@ask 自费路径：费用与中断', () => {
  test.beforeEach(async ({ page, context }) => {
    await seedOwnKey(context);
    await loginAsSeedUser(page);
  });

  test('费用明细显示本轮的模型与 token', async ({ page }) => {
    const heading = await openRichestArticle(page);
    await stubUpstream(page, {
      toolHeading: heading,
      reasoningText: STUB_REASONING,
      answerText: STUB_ANSWER,
    });

    await openAskDialog(page);
    await askQuestion(page, '这段在讲什么？');
    await expect(page.getByText('E2E-STUB', { exact: false })).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: /费用明细/ }).click();
    await expect(page.getByText('// 本轮会话花费明细')).toBeVisible();

    // 只钉打桩能控制的那两列：缓存命中与出 Token 直接来自 usage 帧。
    // 不钉「入 Token」—— 没有 usage 帧的那一步（这里的首轮工具调用）由驱动估算，不归用例管。
    const firstRow = page.locator('table tbody tr').first();
    await expect(firstRow).toContainText('deepseek-chat');
    await expect(firstRow).toContainText('/ 900');
    await expect(firstRow).toContainText('48');
  });

  test('生成中点停止，本轮标「已中断」', async ({ page }) => {
    const heading = await openRichestArticle(page);
    // 响应扣住 8 秒，把界面钉在「生成中」——否则没有可中断的窗口
    await stubUpstream(
      page,
      { toolHeading: heading, reasoningText: STUB_REASONING, answerText: STUB_ANSWER },
      { responseDelayMs: 8_000 },
    );

    await openAskDialog(page);
    await askQuestion(page, '这段在讲什么？');

    const stopButton = page.getByRole('button', { name: '停止生成' });
    await expect(stopButton).toBeVisible();
    await stopButton.click();

    await expect(stopButton).toBeHidden();
    // 思考块与工具块也各有「已中断」，这里只认消息上那一枚
    await expect(page.getByText('已中断').first()).toBeVisible();
  });
});
