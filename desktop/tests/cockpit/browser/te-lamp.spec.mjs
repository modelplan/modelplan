// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

test('D24: one subscription lamp breathes white and switches to orange when selected', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme: 'day' }, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);

  const data = sampleWithDetails();
  const row = data.projection.rows[0];
  row.state = 'fresh';
  row.expiresAt = null;
  const account = row.accounts[0];
  account.valueState = 'current';
  account.observedAt = '2026-11-04T11:58:00Z';
  account.freshUntil = '2026-11-04T13:00:00Z';
  account.activity = [{ subscriptionRef: account.subscriptionRef, sessionRef: '00000000000000a1',
    bindingVerified: true, phase: 'model', recordAt: account.observedAt, expiresAt: '2026-11-04T12:09:00Z' }];
  expect(await receive('display', { data })).toBe(true);

  const key = page.getByRole('button', { name: /1 · Codex/ });
  const lamp = key.locator('.te-running-lamp');
  await expect(key).toHaveAttribute('data-running', 'true');
  await expect(lamp).toHaveCount(1);
  expect(await key.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none');
  await expect(lamp).toHaveCSS('animation-name', 'te-breathe');
  await expect(lamp).toHaveCSS('animation-duration', '2.8s');
  await expect(lamp).toHaveCSS('animation-timing-function', 'cubic-bezier(0.45, 0, 0.55, 1)');
  await expect(lamp).toHaveCSS('animation-play-state', 'running');
  expect(await lamp.evaluate(node => node.getAnimations()[0].effect.getKeyframes().map(frame => Number(frame.opacity))))
    .toEqual([1, 0.35, 1]);

  await key.press('Enter');
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  await expect(lamp).toHaveCSS('background-color', 'rgb(223, 96, 76)');
  await expect(lamp).toHaveCSS('animation-name', 'none');
  await page.locator('[data-role=te-all]').press('Enter');
  await expect(lamp).toHaveCSS('animation-name', 'te-breathe');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await receive('appearance', { ...appearance, reduceMotion: true })).toBe(true);
  await expect(lamp).toHaveCSS('animation-name', 'none');
  await expect(lamp).toHaveCSS('opacity', '1');
});
