// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { quotaTimeline } from '../quota-display-fixture.mjs';

linkCompiledStudy();
const { displayedWindow, longColumn, monthlyOnly, monthlyQuota, quotaCells, quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { quotaEvents } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-events.js');
const { teLongColumn } = await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');

const now = Date.parse('2026-11-04T12:00:00Z'), HOUR = 3_600_000, DAY = 24 * HOUR;
const at = ms => new Date(now + ms).toISOString();
const shapes = {
  session: ['session', 18_000, 'main', '5 hours', '5 小时'], weekly: ['weekly', 604_800, 'main', 'Weekly', '每周'],
  monthly: ['monthly', 2_592_000, 'main', 'Monthly', '每月'], mcp: ['monthly', 2_592_000, 'mcp', 'MCP', 'MCP'],
};
/** The windows as Go sends them: the MCP count has the main pool too. */
function win(kind, remainingPercent, reset, extra = {}) {
  const [role, durationSeconds, limitKey, en, zh] = shapes[kind];
  return { id: kind, role, durationSeconds, limitKey, poolKey: 'main', label: { en, zh }, resetMode: 'fixed', remainingPercent,
    resetsAt: reset === null ? null : at(reset), current: true, observedAt: at(-60_000), validUntil: at(HOUR), ...extra };
}
function member(id, windows, runsOut = {}) {
  const forecasts = Object.entries(runsOut).map(([windowId, ms]) => ({ windowId, basis: 'recent-rate', runsOutAt: at(ms) }));
  const account = { subscriptionRef: id, kind: 'subscription', valueState: 'current', observedAt: at(-60_000), freshUntil: at(HOUR),
    plan: { id: 'pro', name: { en: 'Pro', zh: 'Pro' } }, windows };
  const row = { id, state: 'fresh', consent: 'allowed', reason: { code: 'ok' }, name: { en: id, zh: id }, surfaces: ['dock'] };
  return { ...row, accounts: [{ ...account, quotaDisplay: quotaTimeline(row, account, forecasts, now) }] };
}
const rowsOf = (...members) => quotaRows({ projection: { rows: members }, subscriptions: [] }, now);
const surface = rows => ({ rows, model: { data: { details: {}, projection: { rows: [] } }, now } });
test('a monthly quota and the MCP call count are told apart by role and limitKey', () => {
  assert.equal(monthlyQuota(win('monthly', 50, DAY)), true);
  assert.equal(monthlyQuota(win('mcp', 50, DAY)), false);
  assert.equal(monthlyQuota(win('weekly', 50, DAY)), false);
});

test('the MCP count is never the main number or the second column, not even as the tightest or used up', () => {
  for (const left of [3, 0]) {
    const zcode = member('zai', [win('session', 80, HOUR), win('weekly', 60, 3 * DAY), win('mcp', left, 9 * DAY)]);
    // The engine itself names the count: without the shared rule this row would show it.
    assert.equal(zcode.accounts[0].quotaDisplay[0].limitingWindowId, 'mcp');
    const [row] = rowsOf(zcode);
    assert.equal(displayedWindow(row).wire.id, 'weekly');
    assert.deepEqual(quotaCells(row).fields.map(window => window?.wire.id), ['session', 'weekly']);
    assert.equal(quotaCells(row).tightest.wire.id, 'weekly');
    assert.equal(row.display.available, true);
    assert.equal(row.display.state, 'normal');
    assert.equal(row.windows.length, 3, 'the count stays in the list of its own page');
    assert.equal(quotaEvents(surface([row]), [row], now).allBlocked, false);
  }
});

test('an exhausted week still stops a subscription whose MCP count is left or used up', () => {
  for (const left of [40, 0]) {
    const [row] = rowsOf(member('zai', [win('session', 80, HOUR), win('weekly', 0, 3 * DAY), win('mcp', left, 9 * DAY)]));
    assert.equal(displayedWindow(row).wire.id, 'weekly');
    assert.equal(row.display.available, false);
    assert.equal(row.display.state, 'used_up');
    const events = quotaEvents(surface([row]), [row], now);
    assert.equal(events.allBlocked, true);
    assert.equal(events.ordered.find(event => event.kind === 'restore')?.at, now + 3 * DAY);
  }
});

test('a subscription with only an MCP count has no number of its own', () => {
  for (const left of [40, 0]) {
    const [row] = rowsOf(member('zai', [win('mcp', left, 9 * DAY)]));
    assert.equal(displayedWindow(row), undefined);
    assert.deepEqual(quotaCells(row).fields, [undefined, undefined]);
    assert.equal(monthlyOnly(row), false);
    // Neither available nor used up: the count says nothing about the plan.
    assert.deepEqual([row.display.available, row.display.readingUsable, row.display.state], [false, false, 'normal']);
  }
});

test('week and month in one subscription: the one that blocks first is written', () => {
  const second = (windows, runsOut) => quotaCells(rowsOf(member('kimi', windows, runsOut))[0]).fields[1].wire.id;
  assert.equal(second([win('weekly', 60, 3 * DAY), win('monthly', 20, 9 * DAY)]), 'monthly');
  assert.equal(second([win('weekly', 20, 3 * DAY), win('monthly', 60, 9 * DAY)]), 'weekly');
  assert.equal(second([win('weekly', 20, 3 * DAY), win('monthly', 60, 9 * DAY)], { monthly: DAY }), 'monthly');
  assert.equal(second([win('weekly', 0, 3 * DAY), win('monthly', 5, 9 * DAY)]), 'weekly');
  // Both used up: usable again only when the later one is back. An unknown time is later than any known one.
  assert.equal(second([win('weekly', 0, 3 * DAY), win('monthly', 0, 9 * DAY)]), 'monthly');
  assert.equal(second([win('weekly', 0, 9 * DAY), win('monthly', 0, 3 * DAY)]), 'weekly');
  assert.equal(second([win('weekly', 0, 3 * DAY), win('monthly', 0, null)]), 'monthly');
});

test('the second column is called week, month or both, in English and Chinese', () => {
  const [week, month, count] = rowsOf(member('codex', [win('weekly', 60, DAY)]), member('kimi', [win('monthly', 60, DAY)]),
    member('zai', [win('weekly', 60, DAY), win('mcp', 1, DAY)]));
  assert.equal(longColumn([week, count]), 'week');
  assert.equal(longColumn([month]), 'month');
  assert.equal(longColumn([week, month]), 'both');
  assert.equal(longColumn([]), 'week');
  assert.deepEqual(Object.values(teLongColumn.en), ['Week', 'Month', 'Week / Month', 'mo']);
  assert.deepEqual(Object.values(teLongColumn['zh-CN']), ['周', '月', '周 / 月', '月']);
});

test('a monthly quota is always called month; two in one subscription keep the names that tell them apart', () => {
  const names = windows => rowsOf(member('kiro', windows))[0].windows.map(window => window.wire.label.zh);
  assert.deepEqual(names([win('weekly', 60, DAY), win('monthly', 60, DAY), win('mcp', 60, DAY)]), ['每周', '月', 'MCP']);
  assert.deepEqual(names([win('monthly', 60, DAY, { limitKey: 'kiro_credits', label: { en: 'Credit', zh: '积分' } }),
    win('monthly', 60, DAY, { id: 'agent', limitKey: 'kiro_agentic_requests', label: { en: 'Agent', zh: '智能体' } })]), ['积分', '智能体']);
});

// #2866 meets #2607: the engine never gives a one-time grant a column, also where this page picks the column again.
test('a one-time grant does not take the column of a used-up month that runs over', () => {
  const grant = { ...win('weekly', 10, null), id: 'bonus', role: 'other', durationSeconds: null, poolKey: 'other', limitKey: 'other',
    resetMode: 'unknown', expiresAt: at(5 * DAY), label: { en: 'Bonus', zh: '赠送' } };
  const kiro = member('kiro', [win('monthly', 0, 9 * DAY, { full: true }), grant]);
  // What the engine sends: the month keeps the column.
  for (const entry of kiro.accounts[0].quotaDisplay) entry.cells = [{}, { windowId: 'monthly' }];
  const [row] = rowsOf(kiro);
  assert.equal(quotaCells(row).fields[1].wire.id, 'monthly');
  assert.equal(longColumn([row]), 'month');
});
