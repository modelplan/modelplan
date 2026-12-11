// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');

test('TE reminders open in the lower screen and only the second Alerts press acknowledges the current quota cycle', async ({ page }) => {
  const data = sampleWithDetails();
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  row.state = 'fresh';
  row.consent = 'allowed';
  row.expiresAt = null;
  account.valueState = 'current';
  account.observedAt = '2026-11-04T12:25:00Z';
  account.freshUntil = '2026-11-04T13:00:00Z';
  account.windows = [{ ...account.windows[0], id: 'week', role: 'weekly', durationSeconds: 604_800,
    label: { en: 'Week', zh: '周' }, remainingPercent: 8, full: false, current: true,
    resetsAt: '2026-11-08T12:30:00Z', validUntil: account.freshUntil }];
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell, redBelow: 15 })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));

  const key = page.getByRole('button', { name: 'Alerts', exact: true });
  await expect(key).toHaveAttribute('data-unread', '1', { timeout: 2500 });
  await key.press('Enter');
  await expect(page.locator('[data-role=te-reminder-list]')).toContainText('Codex');
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  const acks = () => page.evaluate(() => window.sent.filter(message => message.action === 'cautionAck'));
  expect(await acks()).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(key).toHaveAttribute('data-unread', '1');

  await key.press('Enter');
  await key.press('Enter');
  await expect(key).toHaveAttribute('data-unread', '0');
  expect(await acks()).toHaveLength(1);
  expect((await acks())[0].ids).toHaveLength(1);

  account.windows[0].resetsAt = '2026-11-15T12:30:00Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '1');
});
