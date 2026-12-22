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

// The actual SVG seam keeps the capped grey positions and the selected white line.
test('the ninth model selection renders eight grey points with one selected line', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  const models = fixture(9, 6);
  const rendered = modelMap(models, models[8], null, false, 'en').html;
  assert.equal((rendered.match(/class="used-model"/g) ?? []).length, 8);
  assert.equal((rendered.match(/<g class="focus">/g) ?? []).length, 1);
  assert.equal((rendered.match(/class="unused-model"/g) ?? []).length, 0);
  assert.match(rendered, /data-role="te-selected-cross"/);
  assert.match(rendered, /9 used · 0 unused shown/);
});


test('a used model excluded by a verified roster does not take a chart place', () => {
  const models = fixture(5, 6);
  models[4].chartExcluded = true;
  const result = comparisonPoints(models, models[0]);
  assert.equal(result.count, 4);
  assert.deepEqual(result.used.map(({ key }) => key), models.slice(0, 4));
  assert.equal(result.rings.length, 4);
});

test('show all includes dominated unused models and removes the eight-point cap', () => {
  const models = fixture(9, 6);
  models[14].model.efforts[0].ability = 1;
  const result = comparisonPoints(models, models[0], true);
  assert.equal(result.used.length, 9);
  assert.equal(result.rings.length, 6);
  assert.equal(result.rings.at(-1).key, models[14]);
});

test('the best-value boundary starts at the selected ladder’s cheaper tier and excludes unused rings', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const models = fixture(2, 1);
  models[0].model.efforts.push({ effort: 'low', label: 'Low', ability: 5, cost: 0.5, time: 30 });
  const chart = modelMap(models, models[0], null, false, 'en').html;
  const [, boundary] = chart.match(/data-role="te-frontier"><polyline points="([^"]+)"/);
  const [, selected] = chart.match(/<g class="focus"><polyline points="([^"]+)"/);
  const [, ringX, ringY] = chart.match(/class="unused-model" cx="([^"]+)" cy="([^"]+)"/);
  assert.equal(boundary.split(' ')[0], selected.split(' ')[0]);
  assert.ok(!boundary.split(' ').includes(ringX + ',' + ringY));
});
