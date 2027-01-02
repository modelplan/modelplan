// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../fixture.mjs';
import { quotaHistoryScene } from '../quota-states-fixture.mjs';
import { withQuotaDisplay } from '../quota-display-fixture.mjs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { quotaRows, quotaDeadline } = await import('../../../cockpit/.tmp/compiled/src/display/quota.js');
const { projectQuotaHistory } = await import('../../../cockpit/.tmp/compiled/src/display/quota-history.js');

test('quota exposes only display facts and the clock markers for the next redraw', () => {
  const data = capture();
  const row = data.projection.rows[0], account = row.accounts[0], window = account.windows[0];
  const now = Date.parse('2026-10-29T11:59:00Z');
  const from = new Date(now + 1000).toISOString();
  row.surfaces = ['dock'];
  account.valueState = 'current';
  account.quotaDisplay = [
    { state: 'normal', cells: [{ windowId: window.id }], windows: [{ id: window.id, state: 'normal' }] },
    { from, state: 'none', windows: [], cells: [] },
  ];
  window.remainingPercent = 0;
  window.mcpRemaining = 5;
  const [member] = quotaRows(data, now);
  assert.equal(member.windows[0].remaining, 0);
  assert.equal(quotaDeadline([member], now), Date.parse(from));
  assert.equal('accounts' in member.row, false);
  assert.equal('quotaDisplay' in member.row, false);
  for (const key of ['windows', 'activity', 'accountLocator', 'resetCards', 'today']) {
    assert.equal(key in member.account, false, key);
  }
  assert.deepEqual(member.account.quotaDisplay[1], { from, state: 'none' });
  assert.equal('source' in member.windows[0].wire, false);
  assert.equal('validUntil' in member.windows[0].wire, false);
  account.lastFailure = null;
  row.state = 'fresh';
  const [expired] = quotaRows(data, Date.parse(from));
  assert.equal(expired.windows[0].remaining, null);
  assert.equal(expired.windows[0].wire.remainingPercent, null);
  assert.equal(expired.windows[0].wire.mcpRemaining, null);
});

test('#4205: the live day belongs to one subscription and expires at local midnight, even during a preview', () => {
  const scene = quotaHistoryScene({ today: { state: 'since', usedPercent: 12.5, since: new Date(2026, 11, 29, 9, 10).toISOString() },
    weeks: { state: 'some_ran_out', counted: 8, ranOut: 3, lasted: 5, averageLeft: 35 } });
  const at = +new Date(2026, 11, 29, 10, 40);
  const account = scene.data.projection.rows[0].accounts[0];
  account.observedAt = new Date(at - 60_000).toISOString();
  account.freshUntil = new Date(at + 3600_000).toISOString();
  for (const window of account.windows) {
    window.observedAt = account.observedAt;
    window.validUntil = account.freshUntil;
  }
  const data = withQuotaDisplay(scene.data);
  const context = { appearance: { locale: 'en' }, readingOffset: 48 * 3600_000, showUsed: true };
  const project = now => projectQuotaHistory(context, quotaRows(data, now)[0]);
  const before = project(at);
  assert.equal(before.today.text, 'Used 12.5% of the weekly quota since 09:10');
  assert.equal(before.days.total, '48% used since the last reset');
  assert.equal(before.weeks.windowId, 'week');
  const after = project(+new Date(2026, 11, 30));
  assert.equal(after.today, undefined);
  assert.equal(after.days, undefined);
  assert.deepEqual(after.weeks, before.weeks);

  data.history.quotaDays[0].subscriptionRef = '0000000000000040';
  data.history.cycles[0].subscriptionRef = '0000000000000040';
  const other = project(at);
  assert.equal(other.today, undefined);
  assert.equal(other.weeks, undefined);
});
