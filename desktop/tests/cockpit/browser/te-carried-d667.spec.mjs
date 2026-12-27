// SPDX-License-Identifier: MIT
// D667 carried to the TE Deck (#3354): the thresholds grade the Alerts list and never the quota readings, and a used-up
// reading is grey with the time it returns. Built page through its normal bridge; synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { withQuotaDisplay } from '../quota-display-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const NOW = new Date('2026-11-04T12:30:00Z');
const later = hours => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
// The grey of a used-up reading (deck.css, b.te-used-up).
const USED_UP_GREY = 'rgb(149, 149, 146)';

/** Current readings with no forecast and no reset news: only the thresholds could mark anything. */
function fixture(remaining = 75) {
  const data = sampleWithDetails();
  delete data.details.forecasts;
  data.details.resetEvents = [];
  for (const row of data.projection.rows) {
    Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
    for (const account of row.accounts) {
      Object.assign(account, { valueState: 'current', observedAt: later(-0.1), freshUntil: later(1), lastFailure: null });
      for (const window of account.windows)
        Object.assign(window, { current: true, validUntil: later(1), resetsAt: later(2), remainingPercent: remaining });
    }
  }
  return data;
}
const setRemaining = (row, remaining) => {
  for (const account of row.accounts) for (const window of account.windows) window.remainingPercent = remaining;
};

async function open(page, data, load = {}) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(NOW);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell, ...load })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  return receive;
}
async function openAlerts(page) {
  await page.locator('[data-role=te-alert]').press('Enter');
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
}
const lines = (page, level) => page.locator(`[data-role=te-reminder-list] li[data-level=${level}]`);
const readings = page => page.locator('.te-screen [data-role=quota-value]');
/** How each reading is drawn: its ink (the lit bar cells take the same) and whether it carries a warning mark. */
const inks = page => readings(page).evaluateAll(values => values.map(value => {
  const number = value.querySelector('b');
  return `${getComputedStyle(value).color} ${getComputedStyle(number).color} ${value.querySelector('.te-warning') ? '!' : ''}`;
}));

test('C-07 C-23 shared threshold choices use inclusive remaining quota and legacy fallback (the alert list, D667)', async ({ page }) => {
  const data = fixture();
  data.projection.rows = data.projection.rows.slice(0, 1);
  data.subscriptions = [];
  const account = data.projection.rows[0].accounts[0];
  account.subscriptionRef = null;
  account.accountLocator = null;
  const receive = await open(page, data, { redBelow: 25 });
  await openAlerts(page);
  const red = lines(page, 'red');
  const read = async remaining => {
    account.windows[0].remainingPercent = remaining;
    expect(await receive('display', { data })).toBe(true);
  };
  for (const threshold of [10, 15, 20, 25, 30, 40]) {
    expect(await receive('appearance', { ...appearance, redBelow: threshold })).toBe(true);
    await read(threshold);
    await expect(red, `at ${threshold}`).toHaveCount(1);
    await read(threshold + 1);
    await expect(red, `above ${threshold}`).toHaveCount(0);
  }
  // A value that is not one of the choices reads as the legacy 25.
  expect(await receive('appearance', { ...appearance, redBelow: 16 })).toBe(true);
  await read(20);
  await expect(red).toHaveCount(1);
  await read(26);
  await expect(red).toHaveCount(0);
});

test('load and appearance share the inclusive threshold in the alert list; cells stay calm (D667)', async ({ page }) => {
  const data = fixture(90);
  const receive = await open(page, data, { redBelow: 10 });
  await expect(readings(page).first()).toBeVisible();
  const calm = await inks(page);
  for (const row of data.projection.rows) setRemaining(row, 20);
  expect(await receive('display', { data })).toBe(true);
  expect(await inks(page)).toEqual(calm);
  await openAlerts(page);
  await expect(lines(page, 'amber').first()).toBeVisible();
  await expect(lines(page, 'red')).toHaveCount(0);
  for (const redBelow of [20, 25]) {
    expect(await receive('appearance', { ...appearance, redBelow })).toBe(true);
    await expect(lines(page, 'red').first()).toBeVisible();
    await expect(lines(page, 'amber')).toHaveCount(0);
  }
  expect(await inks(page)).toEqual(calm);
});

test('D539 applies a changed warning setting to the alert list (D667: not to the cells)', async ({ page }) => {
  const data = fixture(45);
  const receive = await open(page, data, { redBelow: 25, yellowBelow: 40 });
  await expect(readings(page).first()).toBeVisible();
  const calm = await inks(page);
  await openAlerts(page);
  await expect(lines(page, 'amber')).toHaveCount(0);
  await expect(lines(page, 'red')).toHaveCount(0);
  expect(await receive('appearance', { ...appearance, redBelow: 25, yellowBelow: 50 })).toBe(true);
  await expect(lines(page, 'amber').first()).toBeVisible();
  expect(await inks(page)).toEqual(calm);
});

test('CKP-ENG-14 / D667 the thresholds no longer colour a cell: 51, 50, 26 and 25 are calm without a forecast, zero is grey', async ({ page }) => {
  const data = fixture(), extra = structuredClone(data.projection.rows[0]);
  extra.id = 'synthetic-fifth';
  extra.name = { en: 'Fifth', zh: 'Fifth' };
  extra.accounts[0].subscriptionRef = null;
  extra.accounts[0].accountLocator = null;
  data.projection.rows.push(extra);
  data.projection.rows.forEach((row, index) => setRemaining(row, [51, 50, 26, 25, 0][index]));
  await open(page, data, { redBelow: 25, yellowBelow: 50 });
  const numbers = page.locator('.te-screen [data-role=quota-value] b');
  await expect(numbers.first()).toBeVisible();
  const shown = await readings(page).evaluateAll(values => values.map(value => Number(value.dataset.remaining)));
  expect([...new Set(shown)]).toEqual([51, 50, 26, 25]);
  const calm = await inks(page);
  expect(new Set(calm).size, calm.join()).toBe(1);
  expect(calm[0]).not.toContain('!');
  expect(calm[0]).not.toContain(USED_UP_GREY);
  // The fifth subscription is on the second page, with nothing left: grey, and still no warning mark.
  await page.locator('[data-role=te-next]').click();
  await expect(readings(page).first()).toHaveAttribute('data-remaining', '0');
  for (const number of await numbers.all()) await expect(number).toHaveCSS('color', USED_UP_GREY);
  await expect(page.locator('.te-screen .te-warning')).toHaveCount(0);
});

for (const lang of ['zh-CN', 'en']) test(`used up (grey since D667), kept and lapsed readings (${lang})`, async ({ page }) => {
  const words = lang === 'en' ? { used: 'Used', back: 'Resets in 3h 18m', failed: "Can't read · 10:30", lapsed: "Can't read · 05:30" } :
    { used: '用完', back: '3 小时 18 分后恢复', failed: '读不到 · 10:30', lapsed: '读不到 · 05:30' };
  const data = fixture(60);
  const [used, kept, lapsed] = data.projection.rows;
  Object.assign(used.accounts[0].windows[0], { remainingPercent: 0, resetsAt: later(3.3) });
  // Read two hours ago, the last read failed, and the reading is still within the time the engine lets it show.
  kept.state = 'failed';
  Object.assign(kept.accounts[0], { valueState: 'retained', observedAt: later(-2), freshUntil: later(-1),
    lastFailure: { code: 'network', at: later(-1) } });
  Object.assign(kept.accounts[0].windows[0], { current: false, validUntil: later(-1), resetsAt: later(5), displayUntil: later(5) });
  // Its time to show has passed, and only the user can act on the cause.
  lapsed.state = 'needs_action';
  Object.assign(lapsed.accounts[0], { valueState: 'retained', observedAt: later(-7), freshUntil: later(-6),
    lastFailure: { code: 'login_expired', at: later(-1) } });
  Object.assign(lapsed.accounts[0].windows[0], { current: false, validUntil: later(-6), resetsAt: later(-0.5), displayUntil: later(-0.5) });
  await open(page, withQuotaDisplay(data), { appearance: { ...appearance, locale: lang } });

  const row = index => page.locator(`.te-screen .te-top [role=row][data-lcd-key="${index}"]`);
  const usedUp = row(0).locator('b.te-used-up');
  await expect(usedUp).toHaveText(words.used);
  await expect(usedUp).toHaveCSS('color', USED_UP_GREY);
  const back = row(0).locator('[data-role=quota-value] small');
  await expect(back).toHaveText(words.back);
  // The return time is written in the deck's neutral ink, the one a current reading's number takes: no alarm colour.
  const ink = await row(3).locator('[data-role=reading-number]').evaluate(e => getComputedStyle(e).color);
  await expect(back).toHaveCSS('color', ink);
  await expect(row(0).locator('.te-warning')).toHaveCount(0);

  await expect(row(1)).toContainText(words.failed);
  await expect(row(1).locator('[data-role=reading-number]')).toHaveText('60%');

  await expect(row(2)).toContainText(words.lapsed);
  await expect(row(2)).not.toContainText('60');
  await expect(row(2).locator('[data-role=quota-value]')).toHaveCount(0);
});

/** One window of an account, built on the capture's own, so every wire field is present. */
const windowOf = (base, id, role, durationSeconds, label, more = {}) =>
  ({ ...base, id, role, durationSeconds, label: { en: label[0], zh: label[1] }, ...more });
const WEEK = 604_800;

for (const lang of ['zh-CN', 'en']) test(`b8-owner-1 / D667 Antigravity's Claude/GPT group names itself in its cell (${lang})`, async ({ page }) => {
  const data = fixture(80);
  const row = data.projection.rows[1];
  Object.assign(row, { id: 'antigravity', name: { en: 'Antigravity', zh: 'Antigravity' } });
  const account = row.accounts[0], base = account.windows[0];
  account.windows = [windowOf(base, 'five', 'session', 18_000, ['5h', '5时']), windowOf(base, 'week', 'weekly', WEEK, ['Weekly', '每周']),
    windowOf(base, 'group', 'weekly', WEEK, ['C/GPT', 'C/GPT'],
      { limitKey: 'claude_gpt', poolKey: 'claude_gpt', remainingPercent: 30, modelScope: { models: ['unknown'] } })];
  await open(page, data, { appearance: { ...appearance, locale: lang } });
  const cell = page.locator('.te-screen .te-top [role=cell]').filter({ has: page.locator('[data-reading$=":group"]') });
  await expect(cell.locator('[data-role=reading-number]')).toHaveText('30%');
  await expect(cell.locator('.te-label-name')).toHaveText('C/GPT');
  await expect(cell.locator('.te-label-name')).toBeVisible();
  await expect(cell).not.toContainText(/其他|Other|额外|Extra/);
});

for (const locale of ['zh-CN', 'en']) test(`D667 the reserve count is not clipped by its row (${locale})`, async ({ page }) => {
  const data = fixture(56);
  const [row] = data.projection.rows;
  const account = row.accounts[0], base = account.windows[0];
  account.windows = [windowOf(base, 'five', 'session', 18_000, ['5h', '5时']),
    windowOf(base, 'week', 'weekly', WEEK, ['Weekly', '每周'], { remainingPercent: 0 })];
  const card = (id, hours) => ({ id: id.padStart(64, '0'), expiresAt: later(hours) });
  data.details.subscriptions = [{ subscriptionRef: account.subscriptionRef, resetCounts: [], credits: null, today: [],
    resetCards: { state: 'complete', count: 3, items: [card('1', 40), card('2', 400), card('3', 400)], sources: [], truncated: false } }];
  await open(page, data, { appearance: { ...appearance, locale } });
  await page.locator('.te-screen .te-top [role=row][data-lcd-key="0"]').click();
  const count = page.locator('.te-screen .te-home-reserve b');
  await expect(count).toHaveText(locale === 'en' ? /^3×$/ : /^3\s*次$/);
  await expect(count).toBeVisible();
  const cut = await count.evaluate(number => {
    const row = number.closest('[role=row]'), box = row.getBoundingClientRect(), glass = number.closest('.te-top').getBoundingClientRect();
    const out = [...row.querySelectorAll('*')].filter(part => {
      const r = part.getBoundingClientRect();
      return r.width && (r.top < box.top - .5 || r.bottom > Math.min(box.bottom, glass.bottom) + .5 || r.right > box.right + .5);
    }).map(part => part.textContent.trim());
    return { out, wide: number.scrollWidth > number.parentElement.clientWidth };
  });
  expect(cut).toEqual({ out: [], wide: false });
});
