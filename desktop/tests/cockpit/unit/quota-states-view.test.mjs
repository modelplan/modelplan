// SPDX-License-Identifier: MIT
// #3016: the Chinese view of the Quota page's states is generated from the table and may not fall behind it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTable, renderView, viewURL } from '../../shared/states/quota-view.mjs';

test('the Chinese view is what the table generates', () => {
  assert.equal(readFileSync(viewURL, 'utf8'), renderView(readTable()),
    'quota.zh.md is stale: run node desktop/tests/shared/states/quota-view.mjs');
});

test('a changed table makes the view stale', () => {
  const table = readTable();
  table[0] = { ...table[0], zh: table[0].zh + '；改过' };
  assert.notEqual(readFileSync(viewURL, 'utf8'), renderView(table));
});

test('a field the view would leave out is an error', () => {
  assert.throws(() => renderView([{ ...readTable()[0], added: 'x' }]), /added/);
});
