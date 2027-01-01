// SPDX-License-Identifier: MIT
// #3354: after the host retires a reading, even a delayed tick must leave the TE page empty.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { visualFixture } from '../visual-fixture.mjs';

for (const end of ['clear', 'unload']) test(`${end} forbids later tick or deadline report`, async ({ page }) => {
  await page.addInitScript(() => {
    window.deadlines = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage(raw) {
      const message = JSON.parse(raw);
      if (message.type === 'nextDeadline') window.deadlines.push(message.deadlineUnixMs);
    } } } };
  });
  const now = Date.parse('2026-11-04T12:00:00Z');
  await page.clock.setFixedTime(new Date(now));
  await page.goto('/?skin=te&pageId=' + pageId);
  await page.waitForFunction(() => !!window.modelPlanCockpit);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit?.receive(raw) ?? false, send(type, payload));
  expect(await receive('load', { appearance, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: visualFixture().data })).toBe(true);
  await expect(page.locator('.te-reading').first()).toBeVisible();
  expect(await receive(end, end === 'clear' ? { viewRevision: '4' } : {})).toBe(true);
  const before = await page.evaluate(() => window.deadlines);
  expect(before.length).toBeGreaterThan(0);
  expect(await receive('tick', { nowUnixMs: String(now + 120000), reason: 'deadline' })).toBe(false);
  expect(await page.evaluate(() => window.deadlines)).toEqual(before);
  await expect(page.locator('.te-reading')).toHaveCount(0);
});
