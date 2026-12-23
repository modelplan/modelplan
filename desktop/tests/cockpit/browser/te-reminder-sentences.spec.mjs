// SPDX-License-Identifier: MIT
// #2068: the TE Alerts list reads as the signed design does, one line per sentence, in both languages.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

test.use({ timezoneId: 'UTC' });

const now = new Date('2026-11-04T12:30:00Z');
const later = hours => new Date(now.getTime() + hours * 3_600_000).toISOString().replace('.000Z', 'Z');

function listFixture() {
  const data = sampleWithDetails();
  const [codex, claude, cursor, antigravity] = data.projection.rows;
  for (const row of data.projection.rows) Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
  claude.name = { en: 'Claude', zh: 'Claude' };
  antigravity.name = { en: 'Antigravity', zh: 'Antigravity' };

  const account = codex.accounts[0];
  const seed = { ...account.windows[0], full: false, current: true, validUntil: later(1) };
  const week = { ...seed, id: 'week', role: 'weekly', durationSeconds: 604_800, label: { en: 'Weekly', zh: '每周' },
    remainingPercent: 40, resetsAt: later(125) };
  const session = { ...seed, id: 'five', role: 'session', durationSeconds: 18_000, label: { en: '5 hours', zh: '5 小时' },
    remainingPercent: 8, resetsAt: later(2) };
  Object.assign(account, { valueState: 'current', observedAt: later(-0.1), freshUntil: later(1), windows: [session, week] });
  data.details.forecasts = [{ source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'week',
    runsOutAt: later(53.2), pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  data.details.subscriptions = [{ subscriptionRef: account.subscriptionRef, resetCounts: [], credits: null, today: [], resetCards: {
    state: 'complete', count: 1, items: [{ id: '1'.padStart(64, '0'), expiresAt: later(23) }],
    sources: [], truncated: false } }];

  Object.assign(claude, { state: 'failed' });
  Object.assign(claude.accounts[0], { valueState: 'none', observedAt: null, windows: [],
    lastFailure: { code: 'login_expired', at: later(-3) } });
  // A retained reading with no failure to name: age alone is not a reminder.
  Object.assign(cursor.accounts[0], { valueState: 'retained', observedAt: later(-0.1), lastFailure: null, windows: [] });
  Object.assign(antigravity.accounts[0], { valueState: 'current', observedAt: later(-0.1), freshUntil: later(1), windows: [] });
  data.details.resetEvents = [{ version: 1, id: 'reset', rowId: antigravity.id, provider: 'google', status: 'announced',
    publishedAt: later(-1), expiresAt: later(240), schedule: { from: '2026-11-06T20:42:00Z', through: '2026-11-06T20:42:00Z',
      precision: 'window' }, source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
  data.projection.unread = { records: [] };
  return data;
}

async function openList(page, data, locale) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale }, shell, redBelow: 15 })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.locator('[data-role=te-alert]').press('Enter');
  const list = page.locator('[data-role=te-reminder-list]');
  await expect(list).toBeVisible();
  return { list, receive };
}

// Every text node of the list, with the number of lines it is drawn on.
const wrapped = list => list.evaluate(root => {
  const found = [], walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = new Set([...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top)));
    if (lines.size > 1) found.push(node.textContent.trim());
  }
  return found;
});

const sentences = list => list.locator('li > span').evaluateAll(spans =>
  spans.map(span => span.firstChild.textContent.trim()));

const expected = {
  en: {
    // 17:42 is rounded down as a forecast; the announced 20:42 reads to the half hour, as on the tape.
    lines: ['Codex weekly runs out ~Fri 17:30', 'Codex: 1 reserve · expires in 23h',
      'Claude signed out, quota unreadable', 'Antigravity announced reset Fri 20:30'],
    low: 'Codex 5-hour quota down to 8% · back in 2h', hide: 'Press Alerts again to close', banked: 'banked reset',
  },
  'zh-CN': {
    lines: ['Codex 周额约 五 17:30 用完', 'Codex 储备 1 次 · 23时后到期',
      'Claude 登录过期，读不到额度', 'Antigravity 官宣 五 20:30 重置'],
    low: 'Codex 5时额只剩 8% · 2时后恢复', hide: '再按「提醒」收起', banked: '额外重置',
  },
};

for (const [locale, want] of Object.entries(expected)) {
  test(`#2068: the ${locale} list says what the design says and nothing wraps`, async ({ page }, info) => {
    const { list } = await openList(page, listFixture(), locale);
    await page.screenshot({ path: info.outputPath(`reminders-${locale}.png`) });
    const got = await sentences(list);
    expect.soft([...got].sort()).toEqual([...want.lines, want.low].sort());
    await expect.soft(list.getByRole('heading').locator('small')).toHaveText(want.hide);
    await expect.soft(list).not.toContainText(locale === 'en' ? 'reading from' : '前的读数');
    // The reserve has its own row, so no quota row repeats it under another name.
    await expect.soft(list).not.toContainText(want.banked);
    expect(await wrapped(list)).toEqual([]);
  });
}

test('#2068: each sentence only says what is known', async ({ page }) => {
  const data = listFixture();
  const [codex, , cursor] = data.projection.rows;
  codex.accounts[0].windows[1].resetsAt = null;
  const cards = data.details.subscriptions[0].resetCards;
  cards.count = 2;
  cards.items.push({ id: '2'.padStart(64, '0'), expiresAt: later(40) });
  // A retained reading that does name its cause stays, in the cause's own words.
  cursor.accounts[0].lastFailure = { code: 'network', at: later(-0.1) };
  delete data.details.resetEvents[0].schedule;
  const { list, receive } = await openList(page, data, 'en');
  await expect.poll(() => sentences(list)).toEqual(expect.arrayContaining([
    'Codex: 2 reserves · first expires in 23h',
    'Cursor network problem, quota unreadable',
    'Antigravity official reset · time TBA',
  ]));
  // With no reset time the row names no reset, and Go claims no run-out without one: only what is left.
  const weekly = (await sentences(list)).filter(sentence => sentence.startsWith('Codex weekly'));
  expect(weekly).toEqual(['Codex weekly quota down to 40%']);
  await expect(list.locator('li').filter({ hasText: 'Cursor' }).getByRole('button', { name: 'Retry' })).toBeVisible();
  expect(await wrapped(list)).toEqual([]);

  cards.state = 'partial';
  cursor.accounts[0].lastFailure.code = 'not_signed_in';
  expect(await receive('display', { data })).toBe(true);
  await expect.poll(() => sentences(list)).toEqual(expect.arrayContaining([
    'Codex · some resets expire within 48 hours',
    'Cursor not signed in, quota unreadable',
  ]));

  // The design's dated sentence is for a direct reset on a published day: not banked resets, not a deadline.
  const day = { from: '2026-11-06T12:00:00Z', through: '2026-11-06T12:00:00Z' };
  for (const [kind, precision, start] of [['reset_credit', 'window', 'Antigravity official banked reset'],
    ['direct_reset', 'deadline', 'Antigravity official reset']]) {
    Object.assign(data.details.resetEvents[0], { kind, schedule: { ...day, precision } });
    expect(await receive('display', { data })).toBe(true);
    await expect(list.locator('li > span').filter({ hasText: start })).toHaveCount(1);
    await expect(list).not.toContainText('announced reset');
  }
  // With only the day known, only the date is shown.
  Object.assign(data.details.resetEvents[0], { kind: 'direct_reset', schedule: { ...day, precision: 'date' } });
  expect(await receive('display', { data })).toBe(true);
  await expect.poll(() => sentences(list)).toContain('Antigravity announced reset Nov 6');
});

for (const [locale, sentence, key] of [['en', 'Cursor reading from 6m ago', 'Subscriptions'],
  ['zh-CN', 'Cursor 6 分钟前的读数', '「订阅管理」']]) {
  test(`#2068: the ${locale} list keeps a failed read that has no short cause`, async ({ page }) => {
    const data = listFixture();
    data.projection.rows[2].accounts[0].lastFailure = { code: 'file_unreadable', at: later(-0.1) };
    const { list } = await openList(page, data, locale);
    const row = list.locator('li').filter({ hasText: 'Cursor' });
    await expect(row.locator('[data-act=reminder-settings]')).toContainText(key);
    await expect.poll(() => sentences(list)).toContain(sentence);
    expect(await wrapped(list)).toEqual([]);
  });
}

test('#2068: a list of nothing but old readings is empty', async ({ page }) => {
  const data = listFixture();
  const cursor = data.projection.rows[2];
  data.projection.rows = [cursor];
  data.subscriptions = [];
  Object.assign(data.details, { forecasts: [], subscriptions: [], resetEvents: [] });
  const { list } = await openList(page, data, 'en');
  await expect(list.getByRole('heading')).toContainText('No reminders');
  await expect(list.locator('li')).toHaveCount(0);
});
