// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { deckModel } = await import('../../../cockpit/.tmp/compiled/src/deck-model.js');
const { columnCells, quotaCells, quotaPage } = await import('../../../cockpit/.tmp/compiled/src/display/quota.js');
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

test('a missing verdict exposes neither session nor week', () => {
  const entry = example('the cells hold the short and the long window');
  const legacy = { ...entry.account, quotaDisplay: undefined };
  const [row] = project(entry, now, [legacy]).rows;
  assert.deepEqual(quotaCells(row).fields, [undefined, undefined]);
  assert.ok(row.windows.every(w => w.remaining === null));
  assert.equal(row.display.readingUsable, false);
  assert.equal(row.display.limitingWindowId, undefined);
  const deadline = Date.parse(legacy.windows[0].displayUntil);
  assert.equal(quotaCells(project(entry, deadline, [legacy]).rows[0]).fields[0], undefined);
});

test('the MCP scene keeps the count on its own page and shows the weekly plan in the overview', () => {
  const golden = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/surfaces/scenes.json', import.meta.url)));
  const { projection } = golden.scenes.find(scene => scene.name === 'mcp');
  const { rows } = deckModel({ projection, subscriptions: [] }, Date.parse(golden.now)).quota(false, 'all');
  const row = rows.find(item => item.windows.some(window => window.wire.limitKey === 'mcp'));
  const count = row.windows.find(window => window.wire.limitKey === 'mcp');
  assert.equal(count.remaining, 5);
  const raw = projection.rows.find(tool => tool.id === row.row.id).accounts[0];
  assert.equal(raw.quotaDisplay[0].limitingWindowId, quotaCells(row).fields[1].wire.id);
  assert.equal(quotaCells(row).fields[1].wire.role, 'weekly');
  assert.equal(quotaCells(row).fields[1].remaining, 40);
  assert.equal(row.display.limitingWindowId, quotaCells(row).fields[1].wire.id);
});

test("a named plan column draws the window the engine names, not the narrower scope's", () => {
  const drawn = (name, change = verdict => verdict) => {
    const entry = structuredClone(example(name));
    entry.display.forEach(change);
    const [row] = project(entry).rows;
    return [quotaCells(row).fields[1].wire.id, columnCells(row)[1].wire.id];
  };
  assert.deepEqual(drawn('a scoped window names the week before a tighter month'), ['m', 'w']);
  assert.deepEqual(drawn('a scoped window names the month where the week has no value'), ['m', 'month']);
  // A plan without a value has no column to name: the scoped window stands there with its own label.
  assert.deepEqual(drawn('a scoped window names no plan column that has no value'), ['m', 'm']);
  // The Deck does not choose by itself: it follows another answer of the engine too.
  assert.deepEqual(drawn('a scoped window names the week before a tighter month',
    verdict => { if (verdict.cells[1]?.planWindowId) verdict.cells[1].planWindowId = 'month'; }), ['m', 'month']);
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
