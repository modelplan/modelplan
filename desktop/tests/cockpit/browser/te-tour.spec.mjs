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
  }
  await page.keyboard.press('ArrowLeft');
  await expect(guide).toHaveAttribute('data-step', '4');
  await page.keyboard.press('ArrowRight');
  await guide.getByRole('button', { name: 'Finish' }).click();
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
