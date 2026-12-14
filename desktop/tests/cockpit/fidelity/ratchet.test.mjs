// SPDX-License-Identifier: MIT
// D815 review macrevb-1798-1: the known-mismatch list is a ratchet on exact values. No browser needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { judge, seed } from './ratchet.mjs';

const d = (part, proto, impl) => ({ theme: 'silver', part, kind: 'style', prop: 'color', proto, impl });
const list = () => seed([d('a', 'rgb(1, 1, 1)', 'rgb(2, 2, 2)'), d('b', '4px', '0px')], 'sha1');

test('D815: an unchanged listed difference passes', () => {
  const r = judge([d('a', 'rgb(1, 1, 1)', 'rgb(2, 2, 2)'), d('b', '4px', '0px')], list());
  assert.deepEqual([r.fresh.length, r.changed.length, r.gone.length], [0, 0, 0]);
});
test('D815: a listed difference whose skin value changed fails (same theme/part/kind/prop)', () => {
  const r = judge([d('a', 'rgb(1, 1, 1)', 'rgb(9, 9, 9)'), d('b', '4px', '0px')], list());
  assert.equal(r.changed.length, 1);
});
test('D815: a listed difference whose prototype value changed fails', () => {
  assert.equal(judge([d('a', 'rgb(5, 5, 5)', 'rgb(2, 2, 2)'), d('b', '4px', '0px')], list()).changed.length, 1);
});
test('D815: a new difference fails and a fixed one is reported', () => {
  const r = judge([d('a', 'rgb(1, 1, 1)', 'rgb(2, 2, 2)'), d('c', 'x', 'y')], list());
  assert.deepEqual([r.fresh.length, r.gone.length], [1, 1]);
});
test('D815: there is no write/prune mode: the list changes only through seed()', async () => {
  const mod = await import('./ratchet.mjs');
  assert.equal(mod.prune, undefined);
  assert.deepEqual(Object.keys(mod).sort(), ['judge', 'keyOf', 'seed']);
});
test('D815: a list seeded for another prototype snapshot is not accepted', () => {
  assert.throws(() => judge([], seed([], 'sha-old'), { snapshot: 'sha-new' }), /snapshot/i);
});
