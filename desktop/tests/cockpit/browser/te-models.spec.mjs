// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');

test('D697 and D698: the Models key opens the effort ladder, toggles its wireframe, and previews without applying an effort', async ({ page }) => {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  const [alpha, bravo] = data.details.publication.models;
  alpha.efforts[0].time = 60;
  alpha.efforts[1].time = 120;
  bravo.efforts[0].time = 90;
  data.details.recentSessions = [
    { sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex', model: alpha.id,
      effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T12:25:00Z', totalTokens: 4000 },
    { sessionRef: '00000000000000a2', subscriptionRef: ref, source: 'codex', model: bravo.id,
      effort: 'high', projectLabel: null, lastObservedAt: '2026-11-04T12:20:00Z', totalTokens: 3000 },
  ];
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(animation => animation.finished)));
  const key = page.getByRole('button', { name: 'Models', exact: true });
  await expect(key).toBeEnabled({ timeout: 2500 });
  await key.click();
  const map = page.locator('[data-role=te-effort-map]');
  await expect(map).toHaveAttribute('data-view', 'ladder');
  await expect(map.locator('[data-role=te-recommended-point]')).toHaveCount(2);
  await expect(page.getByRole('heading', { name: 'Current M Alpha' })).toBeVisible();
  await expect(page.locator('[data-role=te-model-key]').first()).toContainText('Alpha');
  await key.click();
  await expect(map).toHaveAttribute('data-view', 'wireframe');

  const messageCount = await page.evaluate(() => window.sent.length);
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowLeft');
  await expect(map.locator('[data-role=te-preview-point]')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Preview L Alpha' })).toBeVisible();
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['−25%', '0.50×', '2.00×']);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Current M Alpha' })).toBeVisible();
  expect(await page.evaluate(from => window.sent.slice(from).filter(message => message.type === 'action'), messageCount)).toEqual([]);
});
