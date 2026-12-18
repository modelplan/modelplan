// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { comparisonPoints } from '../../../cockpit/.tmp/compiled/src/skins/te/models.js';

function fixture(used, unused) {
  return Array.from({ length: used + unused }, (_, i) => ({
    model: { id: String(i), name: 'Model ' + i, recommended: 'medium',
      efforts: [{ effort: 'medium', label: 'Medium', ability: 10 + i, cost: 1 + i, time: 30, star: true }] },
    current: null, base: null, unused: i >= used,
  }));
}

test('nine used and six unused: eight used positions, no rings, nine in header', () => {
  const models = fixture(9, 6);
  const result = comparisonPoints(models, models[0]);
  assert.equal(result.used.length, 8);
  assert.equal(result.rings.length, 0);
  assert.equal(result.count, 9);
});

test('five used and six unused: five used and three rings', () => {
  const models = fixture(5, 6);
  const result = comparisonPoints(models, models[0]);
  assert.equal(result.used.length, 5);
  assert.equal(result.rings.length, 3);
});

test('ninth selected: eight grey model positions, seven other names', () => {
  const models = fixture(9, 6);
  const result = comparisonPoints(models, models[8]);
  assert.deepEqual(result.used.map(({ key }) => key), models.slice(0, 8));
  assert.deepEqual([...result.named], models.slice(0, 7));
  assert.equal(result.count, 9);
});

test('unused selection preserves ring positions and the used count', () => {
  const models = fixture(5, 6);
  const before = comparisonPoints(models, models[0]);
  const after = comparisonPoints(models, models[10]);
  assert.deepEqual(after.rings, before.rings);
  assert.equal(after.count, 5);
});
