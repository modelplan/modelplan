// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../fixture.mjs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { quotaRows, quotaDeadline } = await import('../../../cockpit/.tmp/compiled/src/display/quota.js');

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
