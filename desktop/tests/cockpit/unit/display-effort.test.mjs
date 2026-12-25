// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { displayEffort, keyEffort } from '../../../cockpit/shared/runtime/model-display.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { fieldModel } = await import('../../../cockpit/.tmp/compiled/src/field-model.js');
const { unusedEffort } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');

const efforts = [
  { effort: 'low', label: 'Low', ability: 20, cost: 1 },
  { effort: 'max', label: 'Max', ability: 50, cost: 8 },
  { effort: 'high', label: 'High', ability: 50, cost: 4 },
  { effort: 'xhigh', label: 'XHigh', ability: 60, cost: null },
];
const model = { id: 'hydrogen', name: 'Hydrogen 4', developerId: 'google', recommended: '', efforts };

test('highest priced ability wins without a star, ties choose lower cost', () => {
  assert.deepEqual(displayEffort(model.efforts, model.recommended), { effort: efforts[2], isStar: false });
  assert.deepEqual(displayEffort([efforts[3]], model.recommended), { effort: null, isStar: false });
  const rocket = fieldModel(model);
  assert.equal(rocket.sel[0], 'High');
  assert.equal(rocket.rec, '');
  const key = { model, current: null, base: null };
  assert.equal(unusedEffort(key), 'high');
  assert.equal(keyEffort(key.model, key.current), null);
  assert.equal(unusedEffort({ ...key, current: 'low' }), null);
  assert.equal(keyEffort(key.model, 'low'), 'low');
});

test('a published recommendation wins over the highest ability', () => {
  const starred = { ...model, recommended: 'low' };
  assert.deepEqual(displayEffort(starred.efforts, starred.recommended), { effort: efforts[0], isStar: true });
  assert.equal(fieldModel(starred).rec, 'Low');
  const key = { model: starred, current: null, base: 'low' };
  assert.equal(unusedEffort(key), null);
  assert.equal(keyEffort(key.model, key.current), 'low');
});

// #3238: a level the chart drops (no positive cost, no known tier) is not the reference its labels name.
test('the chart takes its reference tier from the levels it can plot', async () => {
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  try {
    for (const unplottable of [{ effort: 'max', cost: 0 }, { effort: 'turbo', cost: 8 }]) {
      for (const recommended of ['', unplottable.effort]) {
        const what = JSON.stringify({ ...unplottable, recommended });
        const key = { model: { ...model, recommended, efforts: [
          { effort: 'low', label: 'Low', ability: 20, cost: 1, time: 60 },
          { effort: 'high', label: 'High', ability: 50, cost: 4, time: 30 },
          { label: 'Unplottable', ability: 90, time: 20, ...unplottable },
        ] }, current: null, base: null };
        const flat = modelMap([key], key, null, false, 'en', undefined, false, { unfolded: true }).html;
        assert.doesNotMatch(flat, /Infinity|NaN/, what);
        assert.match(flat, /· High · 50 · ×1\.0</, what);
        assert.match(flat, /data-role="te-selected-cross"><polyline/, what);
        if (recommended) continue;
        const solid = modelMap([key], key, null, true, 'en');
        assert.equal(solid.wireframe, true, what);
        assert.match(flat, /class="model-name"[^>]*>Hydrogen 4 H</, what);
        assert.equal((flat.match(/class="unused"/g) ?? []).length, 1, what);
        assert.match(flat, / · showing high · /, what);
        assert.match(solid.html, />Hydrogen 4 H</, what);
      }
    }
  } finally { globalThis.document = originalDocument; }
});
