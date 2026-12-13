// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

test('TE tour shows six accessible steps, finishes once, and can replay after the host resets it', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell })).toBe(true);
  expect(await receive('display', { data: sampleWithDetails() })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  const guide = page.getByRole('dialog', { name: 'Meet the Deck' });
  await expect(guide).toBeVisible();
  await expect(guide.getByRole('heading')).toBeFocused();
  for (let step = 1; step < 6; step++) {
    await page.keyboard.press('ArrowRight');
    await expect(guide).toHaveAttribute('data-step', String(step));
    if (step === 2) {
      await expect(page.locator('[data-role=te-page-key][data-act=page2]')).toHaveText('Where');
      await expect(guide).toContainText('Quota / Usage / Where / Models. Models opens the lineup.');
    }
  }
  await page.keyboard.press('ArrowLeft');
  await expect(guide).toHaveAttribute('data-step', '4');
  await page.keyboard.press('ArrowRight');
  await guide.getByRole('button', { name: 'Enter Finish' }).click();
  await expect(guide).toHaveCount(0);
  const completions = () => page.evaluate(() => window.sent.filter(message => message.action === 'teTourDone'));
  expect(await completions()).toHaveLength(1);
  expect(await receive('appearance', { ...appearance, teTour: false })).toBe(true);
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  await expect(guide).toHaveAttribute('data-step', '0');
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  expect(await completions()).toHaveLength(2);
});

test('TE Settings requests replay from the app', async ({ page }) => {
  await page.setViewportSize({ width: 456, height: 416 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=settings&pageId=' + pageId);
  expect(await page.evaluate(() => window.modelPlanTEPanel.receive({
    version: 1, locale: 'en', theme: 'day', reduceMotion: false, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: true, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
  }))).toBe(true);
  await page.getByRole('button', { name: 'Replay tour' }).click();
  expect(await page.evaluate(() => window.sent)).toEqual([{ action: 'replayTour' }]);
});

test('D712: tour copy belongs to the lower display and the dial demonstration remains read-only', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale: 'zh-CN' }, shell })).toBe(true);
  const firstRun = sampleWithDetails();
  firstRun.projection.rows = [];
  firstRun.details.recentSessions = [];
  expect(await receive('display', { data: firstRun })).toBe(true);
  expect(await receive('detected', { tools: [
    { id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'], quotaLocations: ['saved-login'] },
    { id: 'zai', name: 'ZCode', detected: true, quotaSources: ['status'], quotaLocations: ['saved-login'] },
    { id: 'anti', name: 'Antigravity', detected: true, quotaSources: ['runtime'] },
  ] })).toBe(true);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', teTour: true })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const heading = page.getByRole('heading', { name: '认识操控台' });
  await expect(heading).toBeVisible();
  const [titleBox, screenBox] = await Promise.all([heading.boundingBox(), page.locator('[data-role=te-screen]').boundingBox()]);
  expect(titleBox.y).toBeGreaterThanOrEqual(screenBox.y + screenBox.height / 2);
  await expect(page.locator('.te-screen-title')).toContainText('第一次打开');
  const firstRows = page.locator('.te-first-row');
  await expect(firstRows).toHaveCount(3);
  await expect(firstRows.nth(0)).toContainText('~/.codex/auth.json');
  await expect(firstRows.nth(1)).toContainText('~/.zcode/v2/ 或 ~/.zcode/config.json');
  await expect(firstRows.nth(2)).toContainText('该工具的本机运行时接口');
  for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-role=te-dial]')).toHaveCSS('opacity', '1');
  await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
  expect(await receive('display', { data: sampleWithDetails() })).toBe(true);
  await page.keyboard.press('ArrowRight');
  const tape = page.locator('[data-role=quota-tape]');
  await expect(tape).toBeVisible();
  await expect(page.locator('.te-tour')).toHaveAttribute('data-step', '4');
  await expect(page.locator('.te-tour p')).toContainText('点 ◇ 看重置来源。');
  expect(await page.locator('.te-tour p').first().evaluate(node => getComputedStyle(node).lineHeight)).toBe('15.4px');
  const [title, lastRow, keys, tapeBox] = await Promise.all([
    page.locator('.te-tour h2').boundingBox(), page.locator('.te-top > [role=row]').last().boundingBox(),
    page.locator('.te-tour-controls').boundingBox(), tape.boundingBox(),
  ]);
  expect(title.y).toBeGreaterThanOrEqual(lastRow.y + lastRow.height);
  expect(keys.y + keys.height).toBeLessThanOrEqual(tapeBox.y);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText(/^点菜单栏图标 = 速览/)).toBeVisible();
});
