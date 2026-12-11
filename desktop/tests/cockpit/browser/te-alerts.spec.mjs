// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');

function reminderFixture() {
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
  return data;
}

async function openReminders(page, data, ackedCautions = []) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell, redBelow: 15, ackedCautions })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));

  return receive;
}

const reminderKey = page => page.locator('[data-role=te-alert]');
const acks = page => page.evaluate(() => window.sent.filter(message => message.action === 'cautionAck'));

test('TE reminders open in the lower screen and only the second Alerts press acknowledges the current quota cycle', async ({ page }) => {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  const key = reminderKey(page);
  await expect(key).toHaveAttribute('data-unread', '1', { timeout: 2500 });
  await key.press('Enter');
  await expect(page.locator('[data-role=te-reminder-list]')).toContainText('Codex');
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  expect(await acks(page)).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(key).toHaveAttribute('data-unread', '1');

  await key.press('Enter');
  await key.press('Enter');
  await expect(key).toHaveAttribute('data-unread', '0');
  expect(await acks(page)).toHaveLength(1);
  expect((await acks(page))[0].ids).toHaveLength(1);

  data.projection.rows[0].accounts[0].windows[0].resetsAt = '2026-11-15T12:30:00Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '1');
});

test('B1: holding L opens Alerts without acknowledging until the next physical press', async ({ page }) => {
  await openReminders(page, reminderFixture());
  const key = reminderKey(page);
  await expect(key).toHaveAttribute('data-unread', '1');
  await page.keyboard.down('l');
  await page.keyboard.down('l');
  await page.keyboard.down('l');
  await expect(key).toHaveAttribute('aria-pressed', 'true', { timeout: 2000 });
  await expect(key).toHaveAttribute('data-unread', '1');
  expect(await acks(page)).toHaveLength(0);
  await page.keyboard.up('l');
  await page.keyboard.press('l');
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  await expect(key).toHaveAttribute('data-unread', '0');
  expect(await acks(page)).toHaveLength(1);
  expect((await acks(page))[0].ids).toHaveLength(1);
});

test('ghglm-1709-5: first-run Alerts lists pending consent and offers Settings for an unreadable tool', async ({ page }) => {
  const data = reminderFixture();
  const [pending, failed] = data.projection.rows;
  Object.assign(pending, { state: 'needs_consent', consent: 'unset', accounts: [] });
  Object.assign(failed, { state: 'failed', consent: 'allowed', surfaces: ['menu', 'settings'] });
  Object.assign(failed.accounts[0], { valueState: 'none',
    lastFailure: { code: 'network', at: '2026-11-04T12:26:00Z' } });
  data.projection.rows = [pending, failed];
  data.subscriptions = [];
  await openReminders(page, data);
  await expect(reminderKey(page)).toHaveAttribute('data-unread', '0');
  await reminderKey(page).press('Enter');
  const list = page.locator('[data-role=te-reminder-list]');
  const pendingLine = list.locator('li').filter({ hasText: 'Codex' });
  await expect(pendingLine).toContainText(/waiting for consent/i, { timeout: 2000 });
  const unreadableLine = list.locator('li').filter({ hasText: 'Claude Code' });
  const subscriptions = unreadableLine.getByRole('button', { name: 'Subscriptions' });
  await expect(subscriptions).toBeVisible();
  await subscriptions.press('Enter');
  await expect.poll(() => page.evaluate(() => window.sent.some(message => message.action === 'openSettingsSubscriptions'))).toBe(true);
  expect(await acks(page)).toHaveLength(0);
});

test('ghglm-1709-6: acknowledging survives reopening and reload until the consent or store context clears', async ({ page }) => {
  const data = reminderFixture();
  await openReminders(page, data);
  const key = reminderKey(page);
  const lamp = key.locator('.te-reminder-lamp');
  await expect(lamp).toHaveCSS('display', 'block');
  await key.press('Enter');
  await key.press('Enter');
  const [{ ids }] = await acks(page);
  await expect(lamp).toHaveCSS('display', 'none');
  await key.press('Enter');
  await page.keyboard.press('Escape');
  await expect(lamp).toHaveCSS('display', 'none');

  const receive = await openReminders(page, data, ids);
  await expect(key).toHaveAttribute('data-unread', '0');
  await expect(lamp).toHaveCSS('display', 'none');
  for (const context of [
    { generation: '42', viewRevision: '4' },
    { storeEpoch: 'epoch-next', generation: '42', viewRevision: '5' },
  ]) {
    expect(await receive('clear', context)).toBe(true);
    expect(await receive('display', { ...context, data })).toBe(true);
    await expect(key).toHaveAttribute('data-unread', '1');
    await expect(lamp).toHaveCSS('display', 'block');
    await key.press('Enter');
    await key.press('Enter');
    await expect(lamp).toHaveCSS('display', 'none');
  }
});

test('ghglm-1709-7: the Alerts key announces the unread count', async ({ page }) => {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  const key = reminderKey(page);
  await expect(key).toHaveAccessibleName(/Alerts.*1 unread/i, { timeout: 2000 });
  const originalLamp = await key.locator('.te-reminder-lamp').elementHandle();
  expect(await receive('display', { data })).toBe(true);
  expect(await originalLamp.evaluate(lamp => lamp.isConnected)).toBe(true);
  await key.press('Enter');
  await key.press('Enter');
  await expect(key).toHaveAccessibleName('Alerts');
});

test('D712 round 2: Alerts labels an all-read list and keeps empty quota readings blank', async ({ page }) => {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  const key = reminderKey(page);
  const list = page.locator('[data-role=te-reminder-list]');
  const title = list.getByRole('heading');

  await key.press('Enter');
  await expect.soft(title).toContainText('提醒 1 未读', { timeout: 1500 });
  await key.press('Enter');
  await key.press('Enter');
  await expect.soft(title).toContainText('提醒 全部已读', { timeout: 1500 });
  await expect(list.getByText('没有提醒', { exact: true })).toHaveCount(0);

  expect(await receive('display', { data: { ...data, subscriptions: [],
    projection: { ...data.projection, rows: [] } } })).toBe(true);
  await expect(list.getByText('没有提醒', { exact: true })).toHaveCount(1);
  await expect(page.locator('.te-top > p')).toHaveCount(0, { timeout: 1500 });
});
