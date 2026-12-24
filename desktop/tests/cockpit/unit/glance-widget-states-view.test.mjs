// SPDX-License-Identifier: MIT
// #3020: the Chinese view of the Glance and widget states is generated from the tables and may not fall behind them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TABLES, readTable, renderView } from '../../shared/states/glance-widget-view.mjs';

const STATES = { glance: 48, widget: 61 };

for (const table of TABLES) {
  const rows = () => readTable(table);
  const view = () => readFileSync(table.viewURL, 'utf8');

  test(`${table.name}: the table keeps its states, each with its own id`, () => {
    assert.equal(rows().length, STATES[table.name]);
    assert.equal(new Set(rows().map(row => row.id)).size, rows().length);
  });

  test(`${table.name}: the Chinese view is what the table generates`, () => {
    assert.equal(view(), renderView(table, rows()),
      `${table.name}.zh.md is stale: run node desktop/tests/shared/states/glance-widget-view.mjs`);
  });

  test(`${table.name}: a changed table makes the view stale`, () => {
    const changed = rows();
    changed[0] = { ...changed[0], zh: changed[0].zh + '；改过' };
    assert.notEqual(view(), renderView(table, changed));
  });

  test(`${table.name}: a field the view would leave out is an error`, () => {
    assert.throws(() => renderView(table, [{ ...rows()[0], added: 'x' }]), /added/);
  });
}
