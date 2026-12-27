// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { deckModel } = await import('../../../cockpit/.tmp/compiled/src/deck-model.js');
const { quotaCells, quotaPage } = await import('../../../cockpit/.tmp/compiled/src/display/quota.js');
const table = JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json', import.meta.url)));
const now = Date.parse(table.now);
const example = name => table.cases.find(entry => entry.name === name);
const account = entry => ({ ...entry.account, quotaDisplay: entry.display });
function project(entry, at = now, accounts = [account(entry)]) {
  const row = { ...entry.row, surfaces: ['dock'], accounts };
  return deckModel({ projection: { rows: [row] }, subscriptions: [] }, at).quota(false, 'all');
}

test('a stale aggregate keeps the other account current until its own deadline (#2162)', () => {
  const entry = example('a current account beside an old one stays fresh');
  const old = example('an old reading counts as available for an hour');
  const { rows, nextDeadline } = project(entry, now, [account(entry), account(old)]);
  assert.deepEqual(rows.map(row => row.stale), [false, true]);
  assert.equal(nextDeadline, Date.parse(old.display[1].from));
  const after = project(entry, nextDeadline, [account(entry), account(old)]);
  assert.equal(after.rows[0].stale, false);
  assert.equal(after.nextDeadline, Date.parse(entry.display[1].from));
  assert.equal(project(entry, after.nextDeadline).rows[0].stale, true);
  assert.equal(quotaPage(rows, rows[1], 4).page, 0);
});

test('the engine owns scoped cells, zero, overage and disappearance at expiry', () => {
  for (const name of ['a tighter scoped window stands in and is marked', 'an overage window at 0 % is billed per use',
    'a used-up hard limit wins over an overage']) {
    const entry = example(name);
    for (const verdict of entry.display) {
      const [row] = project(entry, verdict.from ? Date.parse(verdict.from) : now).rows;
      assert.deepEqual(quotaCells(row).fields.map(w => w?.wire.id), verdict.cells.map(cell => cell.windowId), name);
      assert.equal(row.display.payAsYouGo, verdict.payAsYouGo);
      for (const window of row.windows) {
        const shown = verdict.windows.some(item => item.id === window.wire.id);
        assert.equal(window.remaining, shown ? window.wire.remainingPercent : null, name);
      }
    }
  }
});
