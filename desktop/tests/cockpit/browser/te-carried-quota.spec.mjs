// SPDX-License-Identifier: MIT
// Quota decisions (D38, D417, D522, D544) on the TE Deck (#3354), on the built page through its normal bridge. The titles come
// from the removed cockpit page's tests and are kept unchanged. The page draws Go's quotaDisplay and decides nothing about
// a run-out; commands() adds the object Go would send (quota-display-fixture.mjs, held to Go's table).
import { readFileSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { visualFixture } from '../visual-fixture.mjs';

const NOW = Date.parse('2026-11-04T12:00:00Z'), iso = minutes => new Date(NOW + minutes * 60000).toISOString();
async function open(page, data, locale = 'en', form = '') {
  await page.addInitScript(() => { window.posted = []; window.webkit = { messageHandlers: { cockpit: { postMessage(m) { window.posted.push(m); } } } }; });
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto('/?skin=te' + form + '&pageId=' + pageId);
  await page.waitForFunction(() => !!window.modelPlanCockpit);
  const send = commands(), receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale }, shell, redBelow: 25 })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  return { receive };
}

/** The capture's rows and readings are older than this file's clock; TE shows an expired row as the engine says to. */
function live(data) {
  for (const row of data.projection.rows) {
    Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: iso(120) });
    for (const account of row.accounts) Object.assign(account, { observedAt: iso(-2), freshUntil: iso(120) });
  }
}

// One subscription with 60 % of its 5 h window left (above both warning lines) and a reset in 5 h; every other window is
// further above. Only a run-out can put it on the list.
function forecastData(forecast = {}) {
  const data = visualFixture().data, row = data.projection.rows[0], account = row.accounts[0], window = account.windows[0];
  data.projection.rows.splice(1);
  data.subscriptions.splice(1);
  live(data);
  for (const entry of account.windows) entry.remainingPercent = 90;
  window.remainingPercent = 60;
  window.resetsAt = iso(300);
  data.details.forecasts = [{ source: row.id, subscriptionRef: account.subscriptionRef, windowId: window.id,
    runsOutAt: iso(40), pace: 'tight', basis: 'recent-rate', observedAt: iso(-2), ...forecast }];
  return { data, row, account, window };
}

const alerts = page => page.locator('[data-role=te-alert]');
const amber = page => page.locator('[data-role=te-reminder-list] li[data-level=amber]');
const runOutMarks = page => page.locator('[data-role=quota-value] .te-warning, [data-role=deck-run-out]');

/** The trusted run-out is on the reading and in the list: what each case below takes away again. */
async function expectRunOut(page) {
  await expect(runOutMarks(page).first()).toBeVisible();
  await alerts(page).click();
  await expect(amber(page)).toHaveCount(1);
  await alerts(page).click();
}

async function expectNoRunOut(page) {
  await expect(page.locator('[data-role=quota-value]').first()).toBeVisible();
  await expect(runOutMarks(page)).toHaveCount(0);
  await alerts(page).click();
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(amber(page)).toHaveCount(0);
}

for (const [name, forecast] of [['no run-out in the forecast', { runsOutAt: null, basis: 'none', pace: 'on_track' }], ['a run-out already passed', { runsOutAt: iso(-1) }], ['a run-out after the reset', { runsOutAt: iso(301) }]])
  test(`D38 ${name} creates no amber`, async ({ page }) => {
    const { receive } = await open(page, forecastData().data);
    await expectRunOut(page);
    expect(await receive('display', { data: forecastData(forecast).data })).toBe(true);
    await expectNoRunOut(page);
  });

test('D38 an older engine without forecasts creates no amber', async ({ page }) => {
  const { receive } = await open(page, forecastData().data);
  await expectRunOut(page);
  const { data } = forecastData();
  delete data.details.forecasts;
  expect(await receive('display', { data })).toBe(true);
  await expectNoRunOut(page);
});

test('D38 a retained reading never forecasts', async ({ page }) => {
  const { receive } = await open(page, forecastData().data);
  await expectRunOut(page);
  const { data, account } = forecastData();
  account.valueState = 'retained';
  expect(await receive('display', { data })).toBe(true);
  await expectNoRunOut(page);
});

const lastDeadline = page => page.evaluate(() => window.posted.map(m => typeof m === 'string' ? JSON.parse(m) : m)
  .filter(m => m.type === 'nextDeadline').at(-1)?.deadlineUnixMs);

test('D38 the page asks for a tick at the run-out, and the amber clears there with no new reading', async ({ page }) => {
  // The run-out comes before the reading's own next deadline (8 min from now), so the first tick asked for is at it.
  const { data, window: quota } = forecastData({ runsOutAt: iso(5) });
  quota.validUntil = iso(60);
  // A listed session has its own deadlines; this check is about the run-out alone.
  data.details.sessions = [];
  const { receive } = await open(page, data);
  await expectRunOut(page);
  expect(await lastDeadline(page)).toBe(String(NOW + 5 * 60000));
  await page.clock.setFixedTime(new Date(NOW + 5 * 60000));
  expect(await receive('tick', { nowUnixMs: String(NOW + 5 * 60000), reason: 'deadline' })).toBe(true);
  await expectNoRunOut(page);
  expect(Number(await lastDeadline(page))).toBeGreaterThan(NOW + 5 * 60000);
});

// D522: a window that lasts to its reset says nothing about it, in a cell or in the cell's hover. (The Glance's summary
// sentence under its rows is not a cell and is not read here.)
const cellWords = page => page.locator('[data-role=te-deck] [role=cell]').evaluateAll(cells => cells.flatMap(cell =>
  [cell.textContent, ...[cell, ...cell.querySelectorAll('[title], [aria-label]')].flatMap(node => [node.getAttribute('title'), node.getAttribute('aria-label')])])
  .filter(text => text && text.trim()).join(' | '));

for (const lang of ['zh-CN', 'en']) test('D522 guard: no cell line or hover says the window lasts to its reset (' + lang + ')', async ({ page }) => {
  const { data, row, account } = forecastData({ runsOutAt: null, pace: 'on_track' });
  const [five, week] = account.windows;
  five.remainingPercent = 90;
  week.resetsAt = iso(3000);
  data.details.forecasts = [five, week].map(window => ({ ...data.details.forecasts[0], source: row.id, windowId: window.id }));
  const says = /够用|撑到|\blasts?\b/i;
  await open(page, data, lang);
  // All: the cells of the row.
  await expect(page.locator('.te-home-quota-cell').first()).toBeVisible();
  const all = await cellWords(page);
  expect(all).toContain('90');
  expect(all).not.toMatch(says);
  // The subscription's own page: one line per window, with its note cell.
  await page.locator('[data-role=te-subscription]').first().click();
  await expect(page.locator('.te-home-window-row').first()).toBeVisible();
  const windows = await cellWords(page);
  expect(windows).toContain('90');
  expect(windows).not.toMatch(says);
});

// D417: an extra window (a quota beside the plan's two) is named by what it is, never a bare "Other".
const EXTRAS = ['MCP', 'Opus', 'Fable'];
function extraData(resetMinutes = 3000) {
  const data = visualFixture().data, rows = data.projection.rows;
  rows.splice(EXTRAS.length);
  live(data);
  data.subscriptions = [];
  for (const [index, name] of EXTRAS.entries()) {
    const row = rows[index], account = row.accounts[0], [five, week] = account.windows;
    Object.assign(five, { remainingPercent: 80, resetsAt: iso(200) });
    Object.assign(week, { remainingPercent: 55, resetsAt: iso(3000) });
    const extra = { ...week, id: 'weekly:604800:extra:main', label: { en: name, zh: name }, remainingPercent: 31, resetsAt: iso(resetMinutes) };
    if (name === 'MCP') Object.assign(extra, { id: 'monthly:2592000:mcp:main', role: 'monthly', durationSeconds: 2592000, limitKey: 'mcp' });
    else Object.assign(extra, { limitKey: 'other', modelScope: { models: [name.toLowerCase()] } });
    account.windows = [five, week, extra];
    data.subscriptions.push({ subscriptionRef: account.subscriptionRef, accounts: [{ tool: row.id, account: structuredClone(account) }] });
  }
  return data;
}
// The names of the extra windows on All, each in its own row, and whether each is written whole.
const extraNames = page => page.locator('.te-reading .te-label-name').evaluateAll(list =>
  list.map(node => ({ text: node.textContent, whole: node.scrollWidth <= node.clientWidth })));

for (const locale of ['zh-CN', 'en']) test(`D417 extra windows are named in full, never Other (${locale})`, async ({ page }) => {
  // #1849 keeps the time whole. Check the visible names with a one-unit reset and the long form below.
  await open(page, extraData(120), locale);
  await expect(page.locator('.te-reading').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await extraNames(page)).toEqual(EXTRAS.map(text => ({ text, whole: true })));
  await expect(page.locator('[data-role=te-deck]')).not.toContainText(/其他|Other/);
});

for (const lang of ['zh-CN', 'en']) test(`D417 mixed extra windows keep their own names; heading is not "Other" (${lang})`, async ({ page }) => {
  await open(page, extraData(), lang);
  await expect(page.locator('.te-reading')).toHaveCount(EXTRAS.length);
  for (const [index, name] of EXTRAS.entries()) {
    const cell = page.locator('.te-reading').nth(index);
    await expect(cell.locator('.te-label-name')).toHaveText(name);
    await expect(cell.locator('.te-label-reset')).toHaveAttribute('title', new RegExp('^' + name + ' · '));
    const time = cell.locator('.te-label-time');
    expect(await time.evaluate(node => node.getBoundingClientRect().right <= node.parentElement.getBoundingClientRect().right + .5)).toBe(true);
  }
  const headings = page.locator('.te-quota-home-labels small');
  await expect(headings).toHaveCount(3);
  for (const heading of await headings.allTextContents()) expect(heading).not.toMatch(/其他|Other/i);
});

// D544: the Go producer's golden captures. An engine from before `kind` and `baseline` sends neither.
const capture = name => JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/' + name, import.meta.url), 'utf8')).result.data.projection;

test('D544: an older engine reply (no kind, no baseline) reads as before', async ({ page }) => {
  const display = name => {
    const data = visualFixture().data, projection = capture(name);
    data.projection = projection;
    live(data);
    data.subscriptions = [];
    delete data.history;
    data.details.subscriptions = [];
    data.details.sessions = [];
    return data;
  };
  const older = display('rows-api-account-legacy.json');
  expect(older.projection.rows[0].accounts[0].kind).toBeUndefined();
  expect(older.projection.rows[0].accounts[0].credits.baseline).toBeUndefined();
  const { receive } = await open(page, older);
  const row = page.locator('.te-reading').first();
  await expect(row).toContainText('DeepSeek');
  // As before the kind existed: a subscription without quota windows, with no wallet or baseline words of an API account.
  await expect(row.locator('.te-payg-value')).toHaveCount(0);
  await expect(page.locator('[data-role=te-deck]')).not.toContainText(/Pay as you go|Pay-as-you-go|Baseline/);
  // The control: the negotiated reply of the same account is read as an API account.
  expect(await receive('display', { data: display('rows-api-account.json') })).toBe(true);
  await expect(row.locator('.te-payg-value').first()).toBeVisible();
});
