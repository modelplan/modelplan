// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const weeklyID = 'a'.repeat(32);
const dailyID = 'b'.repeat(32);

function unreadRecord(row, account, window, id = weeklyID) {
  return { id, source: row.id, subscriptionRef: account.subscriptionRef,
    windowId: window.id, severity: 'critical', expiresAt: window.validUntil };
}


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
  data.projection.unread = { records: [unreadRecord(row, account, account.windows[0])] };
  return data;
}

async function openReminders(page, data) {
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
  return receive;
}

const reminderKey = page => page.locator('[data-role=te-alert]');
const acks = page => page.evaluate(() => window.sent.filter(message => message.action === 'unreadAck'));

for (const locale of ['en', 'zh-CN']) {
  test(`#4218 every model key and Q, W, E leave Alerts in ${locale}`, async ({ page }) => {
    test.slow();
    const receive = await openReminders(page, teEdgeFixture('models-five'));
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    const alerts = reminderKey(page);
    const keys = page.locator('[data-role=te-model-key]');
    for (const [index, letter] of ['q', 'w', 'e', null].entries()) {
      const key = keys.nth(index);
      await expect(key).toBeEnabled();
      for (const shortcut of letter ? [false, true] : [false]) {
        await alerts.click();
        await expect(alerts).toHaveAttribute('aria-pressed', 'true');
        if (shortcut) await page.keyboard.press(letter);
        else await key.click();
        await expect(alerts).toHaveAttribute('aria-pressed', 'false', { timeout: 1000 });
        await expect(page.locator('[data-act=page' + (letter ? 0 : 3) + ']')).toHaveAttribute('aria-pressed', 'true');
        if (letter) {
          await expect(key).toHaveAttribute('aria-pressed', 'true');
          await expect(page.locator('.te-compare-name')).toHaveText(await key.getAttribute('title'));
          await page.keyboard.press('Escape');
          await expect(page.locator('.te-compare-head')).toHaveCount(0);
        }
      }
    }
  });

  test(`#3295 an alert leads to the subscription and returns to its row in ${locale}`, async ({ page }, info) => {
    const receive = await openReminders(page, reminderFixture());
    const theme = locale === 'en' ? 'day' : 'night';
    expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
    const key = reminderKey(page), alert = page.locator('[data-unread-id="' + weeklyID + '"]');
    const title = page.locator('.te-screen-title b'), overview = await title.innerText();
    await key.press('Enter');
    await expect(alert).toContainText('Codex');
    await expect(alert.locator('.te-lead-mark')).toBeVisible();
    await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
    await page.locator('[data-role=te-deck]').screenshot({ animations: 'disabled',
      path: info.outputPath(locale === 'en' ? 'alerts-open-silver-en-US.png' : 'alerts-open-black-zh-CN.png') });
    await alert.hover();
    await page.mouse.down();
    await expect(alert).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.17)');
    expect(await acks(page)).toHaveLength(0);
    await page.mouse.up();
    await expect(title).toContainText('Codex');
    await expect(key).toHaveAttribute('aria-pressed', 'false');
    expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
    await expect(page.locator('[data-back]')).toHaveAccessibleName(locale === 'en' ? 'Back to Alerts' : '返回 提醒');
    await page.locator('[data-back]').click();
    await expect(title).toHaveText(overview);
    await expect(alert).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title).toContainText('Codex');
    await page.keyboard.press('Escape');
    await expect(alert).toBeFocused();
    await expect(key).toHaveAttribute('aria-pressed', 'true');
    await alert.getByRole('link', { name: /Codex/ }).press('Enter');
    await expect(title).toContainText('Codex');
  });
}

test('#3295 a reminder leads to Quota from every page and goes back to the page it stood over', async ({ page }) => {
  await openReminders(page, reminderFixture());
  const keys = page.locator('[data-role=te-page-key]'), alert = page.locator('[data-unread-id="' + weeklyID + '"]');
  for (const from of [1, 2, 3]) {
    await keys.nth(from).press('Enter');
    await expect(keys.nth(from)).toHaveAttribute('aria-pressed', 'true');
    await reminderKey(page).press('Enter');
    await expect(alert.getByRole('link')).toHaveAccessibleName('Codex · Quota');
    await alert.click();
    await expect(keys.nth(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.te-screen-title b')).toContainText('Codex');
    await page.keyboard.press('Escape');
    await expect(alert).toBeFocused();
    await expect(keys.nth(from)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
  }
});

for (const route of ['Esc', 'Back']) {
  test(`#3295 Alerts keeps its opening IDs after ${route}`, async ({ page }) => {
    const data = reminderFixture();
    const receive = await openReminders(page, data);
    const key = reminderKey(page);
    await key.press('Enter');
    const [row] = data.projection.rows, [account] = row.accounts;
    const daily = { ...account.windows[0], id: 'daily', role: 'daily', durationSeconds: 86_400 };
    account.windows.push(daily);
    data.projection.unread.records.push(unreadRecord(row, account, daily, dailyID));
    expect(await receive('display', { data })).toBe(true);
    const first = page.locator(`[data-unread-id="${weeklyID}"]`);
    await expect(page.locator(`[data-unread-id="${dailyID}"]`)).toBeVisible();
    await first.click();
    if (route === 'Esc') await page.keyboard.press('Escape');
    else await page.locator('[data-back]').click();
    await expect(first).toBeFocused();
    await key.press('Enter');
    await expect(key).toHaveAttribute('aria-pressed', 'false');
    expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
  });
}

test('#4206 following a row acknowledges the opening batch including the update once', async ({ page }) => {
  const data = reminderFixture();
  const [row] = data.projection.rows, [account] = row.accounts;
  const daily = { ...account.windows[0], id: 'daily', role: 'daily', durationSeconds: 86_400 };
  account.windows.push(daily);
  data.projection.unread.records.push(unreadRecord(row, account, daily, dailyID));
  const receive = await openReminders(page, data);
  expect(await receive('appearance', { ...appearance, teUpdateReminder: offer })).toBe(true);
  const key = reminderKey(page);
  await key.press('Enter');
  await expect(key).toHaveAttribute('data-unread', '3');
  await page.locator('[data-unread-id="' + weeklyID + '"]').click();
  expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID, dailyID]]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('End');
  await expect(page.locator('[data-unread-id="' + dailyID + '"]')).toBeFocused();
  await page.keyboard.press('Enter');
  expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID, dailyID]]);
  expect(await page.evaluate(() => window.sent.filter(m => m.action === 'teAcknowledgeUpdate'))).toHaveLength(1);
});

test('TE reminders acknowledge only the opening quota cycles on the second Alerts press', async ({ page }) => {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  const [account] = data.projection.rows[0].accounts;
  const key = reminderKey(page);
  await expect(key).toHaveAttribute('data-unread', '1', { timeout: 2500 });
  await key.press('Enter');
  await expect(page.locator('[data-role=te-reminder-list]')).toContainText('Codex');
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  expect(await acks(page)).toHaveLength(0);
  const [weekly] = account.windows;
  const daily = { ...weekly, id: 'daily', role: 'daily', durationSeconds: 86_400 };
  account.windows.push(daily);
  const unread = data.projection.unread;
  unread.records.push(unreadRecord(data.projection.rows[0], account, daily, dailyID));
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '2');
  await key.press('Enter');
  expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
  await expect(key).toHaveAttribute('data-unread', '2');

  unread.records.shift();
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '1');
  await key.press('Enter');
  await key.press('Enter');
  expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID], [dailyID]]);
  unread.records = [];
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
});

test('B1: holding L never acknowledges until the next physical press', async ({ page }) => {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  const key = page.locator('[data-role=te-alert]');
  await expect(key).toHaveAttribute('data-unread', '1');
  await expect(key).toHaveAttribute('aria-pressed', 'false');

  await page.keyboard.down('l');
  await expect(key).toHaveAttribute('aria-pressed', 'true');
  for (let repeat = 0; repeat < 2; repeat++) {
    await page.keyboard.down('l');
    await expect(key).toHaveAttribute('aria-pressed', 'true', { timeout: 2000 });
    await expect(key).toHaveAttribute('data-unread', '1');
    expect(await acks(page)).toHaveLength(0);
  }

  await page.keyboard.up('l');
  await page.keyboard.press('l');
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  await expect(key).toHaveAttribute('data-unread', '1');
  expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
  data.projection.unread.records = [];
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
});

test.use({ timezoneId: 'UTC' });

test('D712 Alerts uses Chinese durations, occurrence time, unread dots and single-line subscription names', async ({ page }) => {
  const data = sampleWithDetails();
  const [row, claude] = data.projection.rows;
  row.state = claude.state = 'fresh';
  row.consent = 'allowed';
  row.expiresAt = claude.expiresAt = null;
  claude.accounts[0].windows = [];
  const account = row.accounts[0];
  Object.assign(account, { observedAt: '2026-11-04T10:42:00Z', freshUntil: '2026-11-04T13:00:00Z', valueState: 'current',
    windows: [{ ...account.windows[0], id: 'week', role: 'weekly', durationSeconds: 604_800,
      label: { en: 'Week', zh: '周' }, remainingPercent: 8, full: false, current: true,
      resetsAt: '2026-11-07T11:30:00Z', validUntil: '2026-11-04T13:00:00Z' }] });
  data.projection.unread = { records: [unreadRecord(row, account, account.windows[0])] };
  data.details.peaks = [{ rowId: 'codex', startsAt: '2026-11-04T14:00:00Z', endsAt: '2026-11-04T18:00:00Z', status: 'confirmed' }];
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale: 'zh-CN' }, shell, redBelow: 15 })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const key = reminderKey(page);
  await key.press('Enter');
  const list = page.locator('[data-role=te-reminder-list]');
  await expect(list).toContainText('2天23时后恢复', { timeout: 2000 });
  await expect(list).toContainText('1时30分后进入高峰，持续 4 小时');
  await expect(list).toContainText('1 条未读');
  await expect(list).toContainText('再按收起，本次提醒标为已读');
  await expect(list).toContainText('之后新到的仍算未读');
  await expect(list.locator('time').first()).toHaveText('10:42');
  await expect(list.locator('li[data-unread=true]')).toHaveCount(1);
  await expect(list.locator('li[data-forecast=true]')).toHaveCount(0);
  data.details.forecasts = [{ source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'week',
    runsOutAt: '2026-11-04T14:00:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  expect(await receive('display', { data })).toBe(true);
  // D26 §7.4: the reading is from 10:42, too old to predict with. A fresh one predicts.
  await expect(list.locator('li[data-forecast=true]')).toHaveCount(0);
  account.observedAt = '2026-11-04T12:25:00Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(list.locator('li[data-forecast=true] i')).toHaveText('!');
  // #2068: the approved run-out sentence gives the clock time, not the time left.
  await expect(list.locator('li[data-forecast=true]')).toContainText('Codex 周额度约 14:00 用完');
  const name = page.getByRole('row').filter({ hasText: 'Claude Code' }).locator('.te-reading-name');
  await expect(name).toHaveText('Claude Code');
  await expect(name).toHaveCSS('white-space', 'nowrap');
  // The signed Deck grid gives the name column 76 px beside two quota columns and the usage column: names stay on one line and
  // ellipsize with their full text in the tooltip.
  await expect(name).toHaveCSS('text-overflow', 'ellipsis');
  await expect(name).toHaveAttribute('title', 'Claude Code');
  claude.name.zh = 'Claude Code Enterprise';
  Object.assign(claude.accounts[0], { valueState: 'current', observedAt: now.toISOString(),
    freshUntil: '2026-11-04T13:00:00Z', plan: { ...claude.accounts[0].plan, name: { en: 'Enterprise', zh: 'Enterprise 周额 · 储备 2 次' } } });
  expect(await receive('display', { data })).toBe(true);
  const plan = page.getByRole('row').filter({ hasText: 'Claude Code' }).locator('strong small');
  await expect(name).toHaveText('Claude Code Enterprise');
  await expect(plan).toHaveText('Enterprise 周额 · 储备 2 次');
  for (const label of [name, plan]) {
    await expect(label).toHaveCSS('white-space', 'nowrap');
    await expect(label).toHaveCSS('text-overflow', 'ellipsis');
    await expect(label).toHaveAttribute('title', /\S/);
  }
  await key.press('Enter'); await key.press('Enter');
  data.projection.unread.records = [];
  expect(await receive('display', { data })).toBe(true);
  await expect(list.locator('li[data-unread=true]')).toHaveCount(0);
  data.details.peaks = []; data.details.forecasts = []; account.windows[0].remainingPercent = 90;
  expect(await receive('display', { data })).toBe(true);
  await expect(list.getByText('没有提醒', { exact: true })).toHaveCount(1);
  await expect(list).not.toContainText('没有未读提醒');
});

test('Alerts keeps the weekly column and its tighter long window when only the five-hour reading is missing', async ({ page }) => {
  const data = reminderFixture();
  const row = data.projection.rows[1];
  const account = row.accounts[0];
  const week = { ...data.projection.rows[0].accounts[0].windows[0], remainingPercent: 71 };
  const month = { ...week, id: 'other', role: 'monthly', durationSeconds: 2592000,
    remainingPercent: 64, label: { en: 'Month', zh: '月' } };
  row.name.en = 'Claude Code Enterprise';
  Object.assign(row, { state: 'fresh', expiresAt: null, consent: 'allowed' });
  Object.assign(account, { valueState: 'current', observedAt: now.toISOString(), freshUntil: week.validUntil,
    windows: [week, month] });
  await openReminders(page, data);
  const readings = page.getByRole('row').filter({ hasText: 'Claude Code Enterprise' }).locator('[data-role=quota-value]');
  const headings = page.locator('.te-column-labels small');
  const key = page.locator('[data-role=te-alert]');

  for (const open of [false, true]) {
    await expect(key).toHaveAttribute('aria-pressed', String(open));
    // #2607: the second column holds the tighter long window, a month marked as one; the 5-hour column stays blank.
    await expect(readings).toHaveCount(1);
    await expect(readings.first().locator('small')).toContainText(/^mo · /);
    for (const [index, text] of ['64%'].entries()) {
      const reading = readings.nth(index);
      await expect(reading.locator('[data-role=reading-number]')).toHaveText(text);
      const label = await headings.nth(index + 1).boundingBox();
      const value = await reading.boundingBox();
      expect(value.x).toBeCloseTo(label.x, 0);
    }
    if (!open) await key.press('Enter');
  }
});

test('ghglm-1709-5: Alerts routes Retry and Settings by the reader’s reason', async ({ page }) => {
  const data = reminderFixture();
  const [pending, failed] = data.projection.rows;
  Object.assign(pending, { state: 'needs_consent', consent: 'unset', accounts: [] });
  Object.assign(failed, { state: 'failed', consent: 'allowed', surfaces: ['menu', 'settings'] });
  Object.assign(failed.accounts[0], { valueState: 'none', observedAt: '2026-11-04T10:42:00Z',
    lastFailure: { code: 'network', at: '2026-11-04T12:26:00Z' } });
  data.projection.rows = [pending, failed];
  data.subscriptions = [];
  data.projection.unread.records = [];
  const receive = await openReminders(page, data);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  await expect(reminderKey(page)).toHaveAttribute('data-unread', '0');
  await page.keyboard.press('l');
  const list = page.locator('[data-role=te-reminder-list]');
  const pendingLine = list.locator('li').filter({ hasText: 'Codex' });
  await expect(pendingLine).toContainText('等你同意', { timeout: 2000 });
  const unreadableLine = list.locator('li').filter({ hasText: 'Claude Code' });
  const retry = unreadableLine.getByRole('button', { name: '「重试」' });
  const subscriptions = pendingLine.getByRole('button', { name: '「订阅管理」' });
  const actions = () => page.evaluate(() => window.sent.map(message => message.action)
    .filter(action => action === 'retryReadings' || action === 'openSettingsSubscriptions'));
  await expect(unreadableLine).toContainText('上次成功 10:42');
  await expect(unreadableLine.getByRole('button', { name: '「订阅管理」' })).toHaveCount(0);
  await expect(retry).toBeVisible();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await actions()).toEqual(['retryReadings']);
  await expect(list).toHaveCount(0);
  await expect(reminderKey(page)).toBeFocused();
  await page.keyboard.press('l');
  await subscriptions.press('Enter');
  expect(await actions()).toEqual(['retryReadings', 'openSettingsSubscriptions']);
  await expect(list).toHaveCount(0);

  failed.accounts[0].lastFailure.code = 'login_expired';
  failed.surfaces = ['dock', 'menu', 'settings'];
  expect(await receive('display', { data })).toBe(true);
  await page.keyboard.press('l');
  await expect(retry).toBeVisible();
  await retry.click();
  expect(await actions()).toEqual(['retryReadings', 'openSettingsSubscriptions', 'retryReadings']);
  await expect(list).toHaveCount(0);

  failed.accounts[0].lastFailure.code = 'keychain_denied';
  failed.accounts[0].observedAt = null;
  expect(await receive('display', { data })).toBe(true);
  await page.keyboard.press('l');
  await expect(unreadableLine).not.toContainText('上次成功');
  await expect(retry).toHaveCount(0);
  await unreadableLine.getByRole('button', { name: '「订阅管理」' }).press('Enter');
  expect(await actions()).toEqual(['retryReadings', 'openSettingsSubscriptions', 'retryReadings', 'openSettingsSubscriptions']);
  await expect(list).toHaveCount(0);
  expect(await acks(page)).toHaveLength(0);
});

test('ghglm-1709-6: acknowledging survives reopening and reload until the consent or store context clears', async ({ page }) => {
  const data = reminderFixture();
  let receive = await openReminders(page, data);
  const [record] = data.projection.unread.records;
  const key = reminderKey(page);
  const lamp = key.locator('.te-reminder-lamp');
  await expect(lamp).toHaveCSS('background-color', 'rgb(240, 240, 236)');
  expect(await key.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none');
  await key.press('Enter');
  await expect(lamp).toHaveCSS('background-color', 'rgb(223, 96, 76)');
  await page.locator('[data-unread-id]').click();
  expect((await acks(page)).map(message => message.ids)).toEqual([[record.id]]);
  data.projection.unread.records = [];
  expect(await receive('display', { data })).toBe(true);
  await expect(lamp).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.1)');
  await key.press('Enter');
  await page.keyboard.press('Escape');
  await expect(lamp).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.1)');

  receive = await openReminders(page, data);
  await expect(key).toHaveAttribute('data-unread', '0');
  await expect(lamp).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.1)');
  for (const context of [
    { generation: '42', viewRevision: '4' },
    { storeEpoch: 'epoch-next', generation: '42', viewRevision: '5' },
  ]) {
    await key.press('Enter');
    const beforeClear = await acks(page);
    expect(await receive('clear', context)).toBe(true);
    expect(await acks(page)).toEqual(beforeClear);
    data.projection.unread.records = [{ ...record, id: context.viewRevision.repeat(32) }];
    expect(await receive('display', { ...context, data })).toBe(true);
    await expect(key).toHaveAttribute('aria-pressed', 'false');
    await expect(key).toHaveAttribute('data-unread', '1');
    await expect(lamp).toHaveCSS('background-color', 'rgb(240, 240, 236)');
    await key.press('Enter');
    await page.locator('[data-unread-id]').click();
    expect((await acks(page)).at(-1).ids).toEqual([context.viewRevision.repeat(32)]);
    data.projection.unread.records = [];
    expect(await receive('display', { ...context, data })).toBe(true);
    await expect(lamp).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.1)');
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
  data.projection.unread.records = [];
  expect(await receive('display', { data })).toBe(true);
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
  await expect.soft(title).toContainText('提醒 1 条未读', { timeout: 1500 });
  await key.press('Enter');
  await key.press('Enter');
  data.projection.unread.records = [];
  expect(await receive('display', { data })).toBe(true);
  await expect.soft(title).toContainText('提醒 全部已读', { timeout: 1500 });
  await expect(list.getByText('没有提醒', { exact: true })).toHaveCount(0);

  expect(await receive('display', { data: { ...data, subscriptions: [],
    projection: { ...data.projection, rows: [] } } })).toBe(true);
  await expect(list.getByText('没有提醒', { exact: true })).toHaveCount(1);
  await expect(page.locator('.te-top > p')).toHaveCount(0, { timeout: 1500 });
});

test('P2-28: a reminder predicts a run-out only from a trusted forecast', async ({ page }) => {
  const data = reminderFixture();
  const [account] = data.projection.rows[0].accounts;
  const [week] = account.windows;
  week.remainingPercent = 90;
  data.details.forecasts = [{ source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'week',
    runsOutAt: '2026-11-04T14:00:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  const receive = await openReminders(page, data);
  const key = reminderKey(page);
  await expect(key).toHaveAttribute('data-unread', '1');
  week.resetsAt = null; // no reset to run out before
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
  week.resetsAt = '2026-11-08T12:30:00Z';
  account.observedAt = '2026-11-04T12:20:00Z'; // ten minutes old
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
});

const offer = '00000000-0000-4000-8000-000000000123';
for (const [locale, title, label, button, version] of [
  ['en', 'All read', 'ModelPlan update available', 'View update', '1.0 Beta 9'],
  ['zh-CN', '全部已读', 'ModelPlan 有新版本', '查看更新', '1.0 测试版 9'],
]) {
  test(`D831 (${locale}): an acknowledged update stays listed as read until it is no longer offered`, async ({ page }) => {
    const data = reminderFixture();
    data.projection.unread = { records: [] };
    data.projection.rows[0].accounts[0].windows[0].remainingPercent = 80;
    const receive = await openReminders(page, data);
    const look = extra => receive('appearance', { ...appearance, locale, teCanUpdate: true, ...extra });
    const key = reminderKey(page), list = page.locator('[data-role=te-reminder-list]');
    const update = list.locator('li', { hasText: label });

    const details = { teUpdateReminder: offer, teUpdateVersion: version, teUpdateSummary: '<one & two>' };
    expect(await look(details)).toBe(true);
    await expect(key).toHaveAttribute('data-unread', '1');
    await key.press('Enter');
    await expect(update).toHaveAttribute('data-unread', 'true');
    await expect(list.locator('h2 small')).toHaveText(
      locale === 'en' ? 'Press again to close and mark these as read' : '再按收起，本次提醒标为已读');
    await expect(list.locator('.te-alert-note')).toHaveText(locale === 'en' ? 'New alerts stay unread' : '之后新到的仍算未读');
    await expect(update.locator('small')).toHaveText(version + ' · <one & two>');
    await expect(update.getByRole('group')).toHaveAccessibleName(
      [label, version, '<one & two>', locale === 'en' ? 'Unread' : '未读'].join(locale === 'en' ? ', ' : '，'));
    await expect(update.locator('small > *')).toHaveCount(0);
    const view = update.getByRole('button', { name: button, exact: true });
    await expect(update.getByRole('button')).toHaveCount(1);
    const dot = await update.locator('i').evaluate(i => getComputedStyle(i, '::before').backgroundColor);
    expect(dot).toBe('rgb(223, 96, 76)');
    await key.press('Tab');
    await expect(view).toBeFocused();
    await view.press('Enter');
    await expect(list).toBeVisible();
    expect(await updateAcks(page)).toEqual([offer]);
    expect(await page.evaluate(() => window.sent.filter(m => m.action === 'teCheckUpdates').length)).toBe(1);
    await key.press('Enter');
    expect(await page.evaluate(() => window.sent.filter(m => m.action === 'teAcknowledgeUpdate').map(m => m.key))).toEqual([offer]);

    expect(await look({ teUpdateReminder: offer, teUpdateRead: true, teUpdateVersion: version })).toBe(true);
    await expect(key).toHaveAttribute('data-unread', '0');
    await key.press('Enter');
    await expect(list.locator('h2 .te-unread-count')).toHaveText(title);
    await expect(list.locator('h2 small')).toHaveText(locale === 'en' ? 'Press Alerts again to close' : '再按「提醒」收起');
    await expect(list.locator('.te-alert-note')).toHaveCount(0);
    await expect(update).toHaveAttribute('data-unread', 'false');
    await expect(update.locator('small')).toHaveText(version);
    await expect(update.getByRole('group')).toHaveAccessibleName([label, version].join(locale === 'en' ? ', ' : '，'));
    await expect(view).toBeVisible();
    await update.locator('span').click();
    expect(await page.evaluate(() => window.sent.filter(m => m.action === 'teCheckUpdates').length)).toBe(2);
    await key.press('Enter');
    expect(await page.evaluate(() => window.sent.filter(m => m.action === 'teAcknowledgeUpdate').length)).toBe(1);

    // Installed, current or not checked: the host stops naming the offer.
    expect(await look({})).toBe(true);
    await key.press('Enter');
    await expect(update).toHaveCount(0);
  });
}

test('D667: a visible non-key Deck reads the lamp from the engine display', async ({ page }) => {
  const receive = await openReminders(page, reminderFixture());
  const key = reminderKey(page);
  const clear = reminderFixture();
  clear.projection.unread.records = [];
  expect(await receive('display', { data: clear })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
  expect(await receive('shell', { ...shell, attached: false })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: false })).toBe(true);
  expect(await receive('display', { data: reminderFixture() })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '1');
  expect(await receive('display', { data: clear })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
  expect(await page.evaluate(() => window.sent.filter(message => message.type === 'action'))).toEqual([]);
});

test('F06: Alerts follows the shared news clock for a published reset', async ({ page }) => {
  const data = reminderFixture();
  const id = 'published-reset';
  data.details.resetEvents = [{ version: 1, id, provider: 'openai', rowId: data.projection.rows[0].id, status: 'announced',
    publishedAt: '2026-11-04T11:00:00Z', expiresAt: '2026-11-05T11:00:00Z',
    source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
  const receive = await openReminders(page, reminderFixture());
  const news = until => receive('news', { items: [{ id, status: 'announced', untilUnixMs: until }] });
  expect(await news(null)).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await reminderKey(page).press('Enter');
  const reset = page.locator('[data-role=te-reminder-list] li[data-level=blue]');
  await expect(reset).toHaveCount(0);
  expect(await news(String(now.getTime() + 60_000))).toBe(true);
  await expect(reset).toContainText(data.projection.rows[0].name.en);
  expect(await news(null)).toBe(true);
  await expect(reset).toHaveCount(0);
});

test('#4206 hiding and clearing an open list leave the batch unread', async ({ page }) => {
  const receive = await openReminders(page, reminderFixture());
  await reminderKey(page).press('Enter');
  expect(await receive('visibility', { visible: false, occluded: false, key: false })).toBe(true);
  expect(await receive('clear', { generation: '42', viewRevision: '4' })).toBe(true);
  expect(await acks(page)).toEqual([]);
});

test('#4206 following a later arrival reads only the opening batch', async ({ page }) => {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  const key = reminderKey(page);
  await key.press('Enter');
  const [row] = data.projection.rows, [account] = row.accounts;
  const daily = { ...account.windows[0], id: 'daily', role: 'daily', durationSeconds: 86_400 };
  account.windows.push(daily);
  data.projection.unread.records.push(unreadRecord(row, account, daily, dailyID));
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-unread-id="' + dailyID + '"]').click();
  expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
  data.projection.unread.records.shift();
  expect(await receive('display', { data })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '1');
});

for (const route of ['key', 'page', 'tool', 'Esc', 'Back', 'All', 'Retry', 'Settings']) {
  test('#4206 deliberate close by ' + route, async ({ page }) => {
    const data = reminderFixture();
    if (route === 'Retry' || route === 'Settings') {
      const failed = data.projection.rows[1];
      Object.assign(failed, { state: 'failed', consent: 'allowed', surfaces: ['menu', 'settings'] });
      Object.assign(failed.accounts[0], { valueState: 'none', observedAt: '2026-11-04T10:42:00Z',
        lastFailure: { code: route === 'Retry' ? 'network' : 'keychain_denied', at: '2026-11-04T12:26:00Z' } });
    }
    const receive = await openReminders(page, data);
    const key = reminderKey(page);
    await key.press('Enter');
    await expect(key).toHaveAttribute('data-unread', '1');
    if (route === 'All') await page.locator('[data-role=te-all]').press('Enter');
    if (route === 'Retry') await page.locator('[data-act=reminder-retry]').first().press('Enter');
    if (route === 'Settings') await page.locator('[data-act=reminder-settings]').first().press('Enter');
    if (route === 'key') await key.press('Enter');
    if (route === 'page') await page.locator('[data-role=te-page-key]').nth(1).press('Enter');
    if (route === 'tool') await page.locator('[data-role=te-subscription]').first().press('Enter');
    if (route === 'Esc') await page.keyboard.press('Escape');
    if (route === 'Back') {
      await page.locator('[data-unread-id="' + weeklyID + '"]').click();
      await page.locator('[data-back]').click();
      await expect(key).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
    }
    expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
    data.projection.unread.records = [];
    expect(await receive('display', { data })).toBe(true);
    await expect(key).toHaveAttribute('data-unread', '0');
  });
}

for (const route of ['Close', 'Cmd-W', 'Esc', 'collapse']) {
  test('#4210 Reminders during ' + route, async ({ page }) => {
    const data = reminderFixture();
    const receive = await openReminders(page, data);
    const key = reminderKey(page);
    const list = page.locator('[data-role=te-reminder-list]');
    await key.press('Enter');
    await expect(list).toBeVisible();
    if (route === 'Close') await page.locator('[data-role=te-close]').press('Enter');
    if (route === 'Cmd-W') await page.keyboard.press('Meta+w');
    if (route === 'Esc') await page.keyboard.press('Escape');
    if (route === 'collapse') await key.press('Enter');
    const closing = route === 'Close' || route === 'Cmd-W';
    const batch = [[weeklyID]];
    expect((await acks(page)).map(message => message.ids)).toEqual(batch);
    await expect(key).toHaveAttribute('aria-pressed', String(closing));
    // Simulate a repaint during the fade, with a new reminder replacing the old one.
    data.projection.unread.records[0].id = dailyID;
    expect(await receive('display', { data })).toBe(true);
    if (closing) {
      await expect(list).toBeVisible();
      await expect(list.locator('[data-unread-id="' + dailyID + '"]')).toBeVisible();
    } else {
      await expect(list).toHaveCount(0);
    }
    expect(await receive('clear', { viewRevision: '4', dismissed: true })).toBe(true);
    await expect(list).toHaveCount(0);
    expect((await acks(page)).map(message => message.ids)).toEqual(batch);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test('#4210 the half quota is listed as read in ' + locale, async ({ page }) => {
    const data = teEdgeFixture('alerts-half-read', now.toISOString());
    const receive = await openReminders(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    const key = reminderKey(page);
    await expect(key).toHaveAttribute('data-unread', '0');
    await expect(key.locator('.te-reminder-lamp')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.1)');
    await expect(page.locator('[data-role=quota-value][data-remaining="50"]')).toBeVisible();
    await key.press('Enter');
    const list = page.locator('[data-role=te-reminder-list]');
    await expect(list.locator('.te-unread-count')).toHaveText(locale === 'en' ? 'All read' : '全部已读');
    await expect(list.locator('li')).toHaveCount(1);
    await expect(list.locator('li[data-unread=false][data-forecast=false]')).toContainText(/Codex.*50%/);
    await key.press('Enter');
    await expect(key).toHaveAttribute('data-unread', '0');
    expect(await acks(page)).toEqual([]);
  });
}

test('#4206 a user dismissal reads the opening batch before the host clears the Deck', async ({ page }) => {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  expect(await receive('appearance', { ...appearance, teUpdateReminder: offer })).toBe(true);
  await reminderKey(page).press('Enter');
  const [row] = data.projection.rows, [account] = row.accounts;
  const daily = { ...account.windows[0], id: 'daily', role: 'daily', durationSeconds: 86_400 };
  account.windows.push(daily);
  data.projection.unread.records.push(unreadRecord(row, account, daily, dailyID));
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: false })).toBe(true);
  expect(await receive('clear', { viewRevision: '4', dismissed: true })).toBe(true);
  const sent = await page.evaluate(() => window.sent);
  expect(sent.filter(m => m.action === 'unreadAck').map(m => m.ids)).toEqual([[weeklyID]]);
  expect(sent.filter(m => m.action === 'teAcknowledgeUpdate').map(m => m.key)).toEqual([offer]);
  expect(sent.at(-1).type).toBe('cleared');
  expect(sent.find(m => m.action === 'unreadAck').viewRevision).toBe('3');
});

test('#4206 privacy, consent, sleep and quit do not read the open batch', async ({ page }) => {
  const receive = await openReminders(page, reminderFixture());
  await reminderKey(page).press('Enter');
  expect(await receive('visibility', { visible: false, occluded: false, key: false })).toBe(true);
  expect(await receive('clear', { viewRevision: '4', generation: '42', dismissed: true })).toBe(false);
  expect(await receive('clear', { viewRevision: '4', generation: '42' })).toBe(true);
  expect(await acks(page)).toEqual([]);
  const send = await openReminders(page, reminderFixture());
  await reminderKey(page).press('Enter');
  expect(await send('unload', {})).toBe(true);
  expect(await acks(page)).toEqual([]);
});

// #4210: a press in another window of the app ends the list too. The Deck is often not the key window then, and an
// acknowledgement from it is refused, so the opening batch waits until the Deck is key.
const outsidePresses = {
  'a quota press': (receive, data) => receive('shell',
    { ...shell, scope: data.projection.rows[0].accounts[0].subscriptionRef, scopeRevision: 1 }),
  'a consent review': receive => receive('consentReview', { tool: 'grok' }),
};
const updateAcks = page => page.evaluate(() => window.sent.filter(m => m.action === 'teAcknowledgeUpdate').map(m => m.key));
const deckKey = (receive, key) => receive('visibility', { visible: true, occluded: false, key });

async function openListForPress(page) {
  const data = reminderFixture();
  const receive = await openReminders(page, data);
  expect(await receive('appearance', { ...appearance, teUpdateReminder: offer })).toBe(true);
  expect(await receive('detected', { tools: [{ id: 'grok', name: 'Grok', detected: true, quotaSources: ['status'] }] })).toBe(true);
  await reminderKey(page).press('Enter');
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  // A later arrival is not part of the opening batch.
  const [row] = data.projection.rows, [account] = row.accounts;
  const daily = { ...account.windows[0], id: 'daily', role: 'daily', durationSeconds: 86_400 };
  account.windows.push(daily);
  data.projection.unread.records.push(unreadRecord(row, account, daily, dailyID));
  expect(await receive('display', { data })).toBe(true);
  return { data, receive };
}

for (const [name, press] of Object.entries(outsidePresses)) {
  for (const key of [true, false]) {
    test(`#4210 ${name} reads the opening batch once, Deck ${key ? 'key' : 'not key'}`, async ({ page }) => {
      const { data, receive } = await openListForPress(page);
      const lamp = reminderKey(page);
      expect(await deckKey(receive, key)).toBe(true);
      expect(await press(receive, data)).toBe(true);
      await expect(page.locator('[data-role=te-reminder-list]')).toHaveCount(0);
      expect((await acks(page)).map(message => message.ids)).toEqual(key ? [[weeklyID]] : []);
      expect(await updateAcks(page)).toEqual(key ? [offer] : []);
      // Another repaint and a second change of the key window send nothing twice.
      for (const state of [true, false, true]) {
        expect(await deckKey(receive, state)).toBe(true);
        expect(await receive('display', { data })).toBe(true);
      }
      expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
      expect(await updateAcks(page)).toEqual([offer]);
      data.projection.unread.records = [];
      expect(await receive('appearance', { ...appearance, teUpdateReminder: offer, teUpdateRead: true })).toBe(true);
      expect(await receive('display', { data })).toBe(true);
      await expect(lamp).toHaveAttribute('data-unread', '0');
    });
  }

  test(`#4210 a privacy clear forgets the batch of ${name} before the Deck is key`, async ({ page }) => {
    const { data, receive } = await openListForPress(page);
    expect(await deckKey(receive, false)).toBe(true);
    expect(await press(receive, data)).toBe(true);
    await expect(page.locator('[data-role=te-reminder-list]')).toHaveCount(0);
    expect(await receive('clear', { viewRevision: '4' })).toBe(true);
    const next = { viewRevision: '4' };
    expect(await receive('visibility', { visible: true, occluded: false, key: true, ...next })).toBe(true);
    expect(await receive('display', { data, ...next })).toBe(true);
    await expect(reminderKey(page)).not.toHaveAttribute('data-unread', '0');
    expect(await acks(page)).toEqual([]);
    expect(await updateAcks(page)).toEqual([]);
  });

  test(`#4210 a dismissal sends the batch of ${name} from the view it clears`, async ({ page }) => {
    const { data, receive } = await openListForPress(page);
    expect(await deckKey(receive, false)).toBe(true);
    expect(await press(receive, data)).toBe(true);
    expect(await receive('clear', { viewRevision: '4', dismissed: true })).toBe(true);
    expect((await acks(page)).map(message => [message.ids, message.viewRevision])).toEqual([[[weeklyID], '3']]);
    expect(await updateAcks(page)).toEqual([offer]);
  });
}

// `after`: the host takes back its own fade. `during`: the page's fade stops because the Deck loses the key window.
for (const when of ['after', 'during']) {
  test(`#4210 a Deck shown again ${when} the page's fade does not keep the read list`, async ({ page }) => {
    const data = reminderFixture();
    const receive = await openReminders(page, data);
    const key = reminderKey(page), list = page.locator('[data-role=te-reminder-list]');
    const closes = () => page.evaluate(() => window.sent.filter(message => message.action === 'close').length);
    await key.press('Enter');
    await expect(list).toBeVisible();
    if (when === 'after') {
      await page.locator('[data-role=te-close]').press('Enter');
      await expect.poll(closes).toBe(1);
    } else {
      // Right after the press, so that the fade cannot end before the Deck loses the key window.
      const lose = commands()('visibility', { visible: true, occluded: false, key: false }).replace(/"sequence":"\d+"/, '"sequence":"500"');
      await page.evaluate(raw => {
        const { sent } = window, push = sent.push;
        sent.push = message => {
          if (message.action === 'unreadAck') {
            sent.push = push;
            setTimeout(() => { window.lost = window.modelPlanCockpit.receive(raw); });
          }
          return push.call(sent, message);
        };
      }, lose);
      await page.locator('[data-role=te-close]').press('Enter');
      await expect.poll(() => page.evaluate(() => window.lost)).toBe(true);
      expect(await closes()).toBe(0);
    }
    expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID]]);
    await expect(list).toBeVisible();
    data.projection.unread.records[0].id = dailyID;
    const late = when === 'after' ? {} : { sequence: '501' };
    expect(await receive('visibility', { visible: true, occluded: false, key: true, ...late })).toBe(true);
    await expect(list).toHaveCount(0);
    await expect(key).toHaveAttribute('aria-pressed', 'false');
    expect(await receive('display', { data, ...(when === 'after' ? {} : { sequence: '502' }) })).toBe(true);
    await expect(key).toHaveAttribute('data-unread', '1');
    // The next opening has its own batch.
    await key.press('Enter');
    await expect(list).toBeVisible();
    await key.press('Enter');
    expect((await acks(page)).map(message => message.ids)).toEqual([[weeklyID], [dailyID]]);
  });
}

test('#4210 a list with nothing unread stays open when the Deck becomes key again', async ({ page }) => {
  const data = teEdgeFixture('alerts-half-read', now.toISOString());
  const receive = await openReminders(page, data);
  await reminderKey(page).press('Enter');
  for (const key of [false, true]) expect(await deckKey(receive, key)).toBe(true);
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  expect(await acks(page)).toEqual([]);
});
