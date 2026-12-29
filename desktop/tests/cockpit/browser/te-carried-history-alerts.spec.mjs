// SPDX-License-Identifier: MIT
// D63 (as amended by D474 §3.3 / §5.1) carried to the TE Deck (#3354): banked resets expiring within 48 hours and
// published peak windows in the Alerts list. Built page through its normal bridge; synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

test.use({ timezoneId: 'UTC' });

const NOW = new Date('2026-11-04T12:30:00Z');
const later = hours => new Date(NOW.getTime() + hours * 3_600_000).toISOString().replace('.000Z', 'Z');

/** Current, ample readings with no forecast and no reset news: the list starts empty. */
function fixture() {
  const data = sampleWithDetails();
  delete data.details.forecasts;
  data.details.resetEvents = [];
  data.details.peaks = [];
  data.details.subscriptions = [];
  data.projection.unread = { records: [] };
  for (const row of data.projection.rows) {
    Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
    for (const account of row.accounts) {
      Object.assign(account, { valueState: 'current', observedAt: later(-0.1), freshUntil: later(1), lastFailure: null });
      for (const window of account.windows)
        Object.assign(window, { current: true, full: false, validUntil: later(1), resetsAt: later(2), remainingPercent: 75 });
    }
  }
  return data;
}

/** `hours` to each banked reset's expiry; null for a card with no expiry time. */
function cards(hours, state = 'complete') {
  const data = fixture();
  data.details.subscriptions = [{ subscriptionRef: data.projection.rows[0].accounts[0].subscriptionRef, resetCounts: [],
    credits: null, today: [], resetCards: { state, count: hours.length, truncated: false, sources: [],
      items: hours.map((h, i) => ({ id: (i + 1).toString(16).padStart(64, '0'), expiresAt: h === null ? null : later(h) })) } }];
  return data;
}

async function open(page, data) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(NOW);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell, redBelow: 25 })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  return receive;
}
const key = page => page.locator('[data-role=te-alert]');
const list = page => page.locator('[data-role=te-reminder-list]');
/** Each row's sentence, without its time, its last reading or its button. The name in it may be a link of its own. */
const sentences = rows => rows.evaluateAll(spans => spans.map(span => {
  const copy = span.cloneNode(true);
  for (const extra of copy.querySelectorAll('small, button')) extra.remove();
  return copy.textContent.trim();
}));
const lines = page => sentences(list(page).locator('li > span'));
// #2704 also lists long-dated reserves in grey; D63's within-48-hour rows are amber.
const amberLines = page => sentences(list(page).locator('li[data-level=amber] > span'));

for (const [name, hours, en, zh] of [
  ['one card inside 48 h', [30, 72], 'Codex: 1 spare reset · expires in 1d 6h', 'Codex 可重置 1 次 · 1天6时后到期'],
  ['two cards inside 48 h', [2, 47.5, 100], 'Codex: 2 spare resets · first expires in 2h', 'Codex 可重置 2 次 · 最早 2时后到期'],
]) test(`D63 banked resets expiring soon are listed: ${name}`, async ({ page }) => {
  const receive = await open(page, cards(hours));
  await key(page).press('Enter');
  await expect.poll(() => amberLines(page)).toEqual([en]);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  await expect.poll(() => amberLines(page)).toEqual([zh]);
});

for (const [name, hours, state] of [['cards later than 48 h', [49, 200], 'complete'], ['an expiry already passed', [-1], 'complete'],
  ['no expiry time', [null], 'complete'], ['unknown cards', [10], 'unknown']])
  test(`D63 no expiring-reset line for ${name}`, async ({ page }) => {
    const receive = await open(page, cards([30]));
    await key(page).press('Enter');
    await expect.poll(async () => (await lines(page)).length).toBe(1);
    expect(await receive('display', { data: cards(hours, state) })).toBe(true);
    if (name === 'cards later than 48 h') {
      await expect(list(page).locator('li[data-level=grey]')).toHaveCount(1);
      await expect(list(page).locator('li[data-level=grey]')).toContainText('first expires in 2d 1h');
      await expect(list(page).locator('li:not([data-level=grey])')).toHaveCount(0);
    } else {
      await expect(list(page)).toContainText('No reminders');
      await expect(list(page).locator('li')).toHaveCount(0);
    }
  });

test('D63 the lamp opens the full list with the expiring resets in it', async ({ page }) => {
  const data = cards([30]);
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  const [window] = account.windows;
  window.remainingPercent = 10;
  data.projection.unread = { records: [{ id: 'a'.repeat(32), source: row.id, subscriptionRef: account.subscriptionRef,
    windowId: window.id, severity: 'critical', expiresAt: window.validUntil }] };
  await open(page, data);
  await expect(key(page)).toHaveAttribute('data-unread', '1');
  await expect(list(page)).toHaveCount(0);
  // The lamp is the Alerts key's own: a press where it is lit is a press of that key.
  const lamp = await key(page).locator('.te-reminder-lamp').boundingBox();
  await page.mouse.click(lamp.x + lamp.width / 2, lamp.y + lamp.height / 2);
  await expect(list(page)).toBeVisible();
  const got = await lines(page);
  expect(got).toHaveLength(2);
  expect(got[0]).toContain('quota down to 10%');
  expect(got[1]).toBe('Codex: 1 spare reset · expires in 1d 6h');
});

test('D63 a subscription joined only by row and route gets no personal reset line', async ({ page }) => {
  const receive = await open(page, cards([30]));
  await key(page).press('Enter');
  await expect.poll(async () => (await lines(page)).length).toBe(1);
  const data = cards([30]);
  data.subscriptions = [];
  expect(await receive('display', { data })).toBe(true);
  await expect(list(page)).not.toContainText('spare reset');
});

const peak = (start, end, status = 'confirmed', rowId = 'codex') =>
  ({ rowId, startsAt: later(start), endsAt: end === null ? null : later(end), status });

test('D63 a peak that has ended, or a row the page does not show, has no line', async ({ page }) => {
  const data = fixture();
  data.details.peaks = [peak(1, 3)];
  const receive = await open(page, data);
  await key(page).press('Enter');
  await expect.poll(async () => (await lines(page)).length).toBe(1);
  for (const gone of [peak(-3, -1), peak(1, 2, 'confirmed', 'declared:not-here')]) {
    data.details.peaks = [gone];
    expect(await receive('display', { data })).toBe(true);
    await expect(list(page).locator('li')).toHaveCount(0);
    data.details.peaks = [peak(1, 3)];
    expect(await receive('display', { data })).toBe(true);
    await expect.poll(async () => (await lines(page)).length).toBe(1);
  }
});

test('D63 without the negotiated field there is no peak line', async ({ page }) => {
  const data = fixture();
  data.details.peaks = [peak(1, 3)];
  const receive = await open(page, data);
  await key(page).press('Enter');
  await expect(list(page)).toContainText('peak');
  delete data.details.peaks;
  expect(await receive('display', { data })).toBe(true);
  await expect(list(page).locator('li')).toHaveCount(0);
});
