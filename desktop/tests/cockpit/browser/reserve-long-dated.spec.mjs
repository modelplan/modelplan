// SPDX-License-Identifier: MIT
// #2704 (supersedes D474's 48-hour limit for the alert list): the built list shows a banked reset that expires later than
// 48 hours as a line of its own, in the ordinary grey, without a lit mark and outside the counts. Both TE finishes,
// both languages. Built page, normal bridge, synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

test.use({ timezoneId: 'UTC' });

const now = new Date('2026-11-04T12:30:00Z'), HOUR = 3_600_000;
const later = hours => new Date(now.getTime() + hours * HOUR).toISOString().replace('.000Z', 'Z');
const LONG = 16 * 24 + 23;
const cardsOf = (hours, state = 'complete') => ({ state, count: hours.length + (state === 'partial' ? 1 : 0), truncated: false,
  sources: [], items: hours.map((h, i) => ({ id: String(i + 1).padStart(64, '0'), expiresAt: later(h) })) });

// One readable Codex with nothing low, so its banked resets are all the list has to say.
function teData(hours, state) {
  const data = sampleWithDetails();
  data.projection.rows.splice(1);
  const [codex] = data.projection.rows, account = codex.accounts[0];
  Object.assign(codex, { state: 'fresh', consent: 'allowed', expiresAt: null });
  const seed = { ...account.windows[0], full: false, current: true, validUntil: later(1) };
  Object.assign(account, { valueState: 'current', observedAt: later(-0.1), freshUntil: later(1),
    windows: [{ ...seed, id: 'week', role: 'weekly', durationSeconds: 604_800, label: { en: 'Weekly', zh: '每周' },
      remainingPercent: 80, resetsAt: later(125) }] });
  data.details.subscriptions = [{ subscriptionRef: account.subscriptionRef, resetCounts: [], credits: null, today: [],
    resetCards: cardsOf(hours, state) }];
  data.projection.unread = { records: [] };
  return data;
}

async function openPage(page, url, data, locale, theme, size) {
  await page.addInitScript(() => { window.webkit ??= { messageHandlers: { cockpit: { postMessage() {} } } }; });
  await page.setViewportSize(size);
  await page.clock.setFixedTime(now);
  await page.goto(url + 'pageId=' + pageId);
  await page.waitForFunction(() => !!window.modelPlanCockpit);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale, theme }, shell, redBelow: 15 })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  return receive;
}

async function openTE(page, data, locale, theme) {
  const receive = await openPage(page, '/?skin=te&', data, locale, theme, { width: 580, height: 528 });
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.locator('[data-role=te-alert]').press('Enter');
  const list = page.locator('[data-role=te-reminder-list]');
  await expect(list).toBeVisible();
  return { list, receive };
}

// The wording of the TE sentence is the list's own (#2068); #3237 renames the noun, so both names are accepted.
const TE = {
  en: { soon: /^Codex: 1 (reserve|spare reset) · expires in 23h$/, long: /^Codex: 1 (reserve|spare reset) · expires in 16d 23h$/,
    many: /^Codex: 2 (reserves|spare resets) · first expires in 16d 23h$/, some: 'Codex · some resets expire after 48 hours' },
  'zh-CN': { soon: /^Codex (储备|可重置) 1 次 · 23时后到期$/, long: /^Codex (储备|可重置) 1 次 · 16天23时后到期$/,
    many: /^Codex (储备|可重置) 2 次 · 最早 16天23时后到期$/, some: 'Codex · 部分额外重置将在 48 小时后到期' },
};
const rows = list => list.locator('li');
const look = row => row.evaluate(node => ({ colour: getComputedStyle(node).color, weight: getComputedStyle(node.querySelector('span')).fontWeight,
  mark: getComputedStyle(node.querySelector('i'), '::before').content }));

for (const [finish, theme] of [['silver', 'day'], ['black', 'night']]) for (const locale of ['en', 'zh-CN']) {
  test(`#2704 TE ${finish} ${locale}: the long-dated reset is its own quiet row`, async ({ page }, info) => {
    const { list, receive } = await openTE(page, teData([23, LONG]), locale, theme);
    await expect(rows(list)).toHaveCount(2);
    const [soon, long] = [rows(list).nth(0), rows(list).nth(1)];
    await expect(soon.locator(':scope > span')).toHaveText(TE[locale].soon);
    await expect(long.locator(':scope > span')).toHaveText(TE[locale].long);
    await expect(long).toHaveAttribute('data-level', 'grey');
    await expect(long).toHaveAttribute('data-unread', 'false');
    await expect(long).toHaveAttribute('data-forecast', 'false');
    // Ordinary grey, no mark: it looks as the other read row does, and the key stays dark.
    expect(await look(long)).toEqual(await look(soon));
    expect((await look(long)).mark).toBe('none');
    await expect(page.locator('[data-role=te-alert]')).toHaveAttribute('data-unread', '0');
    expect(await long.locator(':scope > span').evaluate(node => node.getClientRects().length && node.offsetHeight < 2 * parseFloat(getComputedStyle(node).lineHeight))).toBe(true);
    await page.screenshot({ path: info.outputPath(`te-${finish}-${locale}.png`) });

    // Alone it is still listed; two are counted on one row, dated by the soonest.
    expect(await receive('display', { data: teData([20 * 24, LONG]) })).toBe(true);
    await expect(rows(list)).toHaveCount(1);
    await expect(rows(list).locator(':scope > span')).toHaveText(TE[locale].many);
    // An incomplete list claims no count.
    expect(await receive('display', { data: teData([LONG], 'partial') })).toBe(true);
    await expect(rows(list).locator(':scope > span')).toHaveText(TE[locale].some);
    // An expired one is not listed.
    expect(await receive('display', { data: teData([-1]) })).toBe(true);
    await expect(rows(list)).toHaveCount(0);
  });
}

// Beside a low window: the reset is listed after it, uncounted, and the Quota page says nothing of it.
for (const [finish, theme] of [['silver', 'day'], ['black', 'night']]) for (const locale of ['en', 'zh-CN']) {
  test(`#2704 TE ${finish} ${locale}: beside a low window it is listed, uncounted, not on the Quota page`, async ({ page }, info) => {
    const data = teData([LONG]);
    const [row] = data.projection.rows, [account] = row.accounts, [week] = account.windows;
    week.remainingPercent = 10;
    data.projection.unread = { records: [{ id: 'a'.repeat(32), source: row.id, subscriptionRef: account.subscriptionRef,
      windowId: week.id, severity: 'critical', expiresAt: week.validUntil }] };
    const { list } = await openTE(page, data, locale, theme);
    await expect(rows(list)).toHaveCount(2);
    const [low, long] = [rows(list).nth(0), rows(list).nth(1)];
    await expect(low).toHaveAttribute('data-level', 'red');
    await expect(long.locator(':scope > span')).toHaveText(TE[locale].long);
    await expect(long).toHaveAttribute('data-level', 'grey');
    await expect(long).toHaveAttribute('data-unread', 'false');
    expect((await look(long)).mark).toBe('none');
    await expect(page.locator('[data-role=te-alert]')).toHaveAttribute('data-unread', '1');
    await page.screenshot({ path: info.outputPath(`te-low-${finish}-${locale}.png`) });
    await page.locator('[data-role=te-alert]').press('Enter');
    await expect(list).toBeHidden();
    await expect(page.locator('[data-role=quota-tape]')).toBeVisible();
    await expect(page.locator('.te-screen')).not.toContainText(/16d|16天/);
  });
}
