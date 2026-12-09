import { expect, test, type Page } from '@playwright/test';

/**
 * The LLM App track in a real browser: five cards on the catalog, and each
 * chapter's Python running in Pyodide, filling the request · response · step
 * panels. Mock Mode only — no key, no network to a provider.
 */

const TRACK = [
  { id: 'llm-app-chat', title: 'LLM App 1 · Chat', output: 'answer number: 8000', steps: 5 },
  { id: 'llm-app-image', title: 'LLM App 2 · Image', output: 'date: 2026-12-09', steps: 4 },
  { id: 'llm-app-orchestration', title: 'LLM App 3 · Orchestration', output: 'total_matches: True', steps: 5 },
  { id: 'llm-app-tools', title: 'LLM App 4 · Tool Calling', output: 'VERDICT: PASS', steps: 7 },
  { id: 'llm-app-receipt', title: 'LLM App 5 · 영수증 검증', output: 'VERDICT: PASS', steps: 7 },
];

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
};

test.describe('desktop 1440×900: the LLM App track', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('lists five chapters and runs every one of them', async ({ page }, testInfo) => {
    const errors = collectErrors(page);

    await page.goto('./');
    await expect(page.getByTestId('landing')).toBeVisible();
    for (const item of TRACK) {
      await expect(page.getByTestId(`lesson-card-${item.id}`)).toBeVisible();
      await expect(page.getByTestId(`lesson-track-${item.id}`)).toHaveText('LLM App');
    }
    // the existing lessons are still there
    await expect(page.getByTestId('lesson-card-python-hello')).toBeVisible();
    await expect(page.getByTestId('lesson-card-git-basics')).toBeVisible();
    await expect(page.getByTestId('lesson-card-chat-completion')).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await page.screenshot({ path: testInfo.outputPath('pk13-llm-landing-1440.png'), fullPage: false });

    for (const item of TRACK) {
      await page.getByTestId(`lesson-card-${item.id}`).click();
      await expect(page.getByTestId('lesson-doc')).toContainText(item.title);
      await expect(page.getByTestId('completion-panel')).toBeVisible();
      await expect(page.getByTestId('completion-mode')).toHaveText('Mock Mode');
      await expect(page.getByTestId('completion-model')).toHaveValue('gpt-4.1-mini');
      await expect(page.getByTestId('completion-api-key')).toBeDisabled();
      expect(await overflow(page)).toBe(0);

      await page.getByTestId('run').click();
      await expect(page.getByTestId('py-stdout')).toContainText(item.output, { timeout: 180_000 });

      // the request left the program, the response came back, and the steps were logged
      await page.getByTestId('completion-tab-request').click();
      await expect(page.getByTestId('completion-request')).toContainText('"messages"');
      await page.getByTestId('completion-tab-response').click();
      await expect(page.getByTestId('completion-response')).toContainText('chat.completion');
      await page.getByTestId('completion-tab-steps').click();
      await expect(page.getByTestId('completion-steps').locator('li')).toHaveCount(item.steps);

      await page.screenshot({ path: testInfo.outputPath(`pk13-llm-${item.id}.png`), fullPage: false });
      expect(await overflow(page)).toBe(0);

      await page.getByTestId('brand-home').click();
      await expect(page.getByTestId('landing')).toBeVisible();
    }

    expect(errors, `console errors: ${errors.join(' | ')}`).toEqual([]);
  });

  test('Live Mode asks for the learner’s own connection and keeps the key out of storage', async ({ page }, testInfo) => {
    const errors = collectErrors(page);

    await page.goto('./');
    await page.getByTestId('lesson-card-llm-app-chat').click();
    await expect(page.getByTestId('completion-panel')).toBeVisible();

    await page.getByTestId('completion-mode-live').click();
    await expect(page.getByTestId('completion-mode')).toHaveText('Live Mode');
    await expect(page.getByTestId('completion-api-key')).toBeEnabled();
    expect(await overflow(page)).toBe(0);

    // With no Base URL the run stops with a clear message instead of a network error.
    await page.getByTestId('run').click();
    await expect(page.getByTestId('py-stdout')).toContainText('Live Mode 에는 Base URL 이 필요합니다', {
      timeout: 180_000,
    });

    const stored = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    expect(stored).not.toContain('apiKey');
    expect(stored).not.toContain('sk-');

    await page.screenshot({ path: testInfo.outputPath('pk13-llm-live-mode.png'), fullPage: false });
    expect(errors, `console errors: ${errors.join(' | ')}`).toEqual([]);
  });
});

test.describe('mobile 390×844: the LLM App track', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test('opens a chapter and fits the output tab with zero overflow', async ({ page }, testInfo) => {
    const errors = collectErrors(page);

    await page.goto('./');
    await expect(page.getByTestId('lesson-card-llm-app-receipt')).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await page.screenshot({ path: testInfo.outputPath('pk13-llm-landing-390.png'), fullPage: false });

    await page.getByTestId('lesson-card-llm-app-receipt').click();
    await expect(page.getByTestId('mtab-output')).toBeVisible();
    await page.getByTestId('mtab-output').click();
    await expect(page.getByTestId('completion-panel')).toBeVisible();
    await expect(page.getByTestId('completion-mode')).toHaveText('Mock Mode');
    expect(await overflow(page)).toBe(0);

    // On a phone the Run button sits in the editor pane's header.
    await page.getByTestId('mtab-editor').click();
    await page.getByTestId('run').click();
    await page.getByTestId('mtab-output').click();
    await expect(page.getByTestId('py-stdout')).toContainText('VERDICT: PASS', { timeout: 180_000 });
    await page.getByTestId('completion-tab-steps').click();
    await expect(page.getByTestId('completion-steps').locator('li')).toHaveCount(7);
    expect(await overflow(page)).toBe(0);

    await page.screenshot({ path: testInfo.outputPath('pk13-llm-mobile-390.png'), fullPage: false });
    expect(errors, `console errors: ${errors.join(' | ')}`).toEqual([]);
  });
});
