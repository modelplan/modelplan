// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildModelsComparison } from '../../../cockpit/.tmp/compiled/src/skins/te/models-comparison.js';

const level = (effort, ability, cost) => ({ effort, label: effort, ability, cost });
const model = (id, ability, cost, extra = {}) => ({
  model: { id, name: id, recommended: 'medium', efforts: [level('medium', ability, cost)] },
  used: false,
  ...extra,
});
const base = model('base', 20, 5, { used: true });
const costly = model('costly', 24, 9, { used: true });
const upgrade = model('upgrade', 22, 6);
const saving = model('saving', 19.5, 4);
const weak = model('weak', 17, 2);
const beaten = model('beaten', 18, 8);
const single = {
  ...base,
  usedEfforts: new Set(['medium']),
  model: { ...base.model, efforts: [level('low', 16, 2), ...base.model.efforts, level('high', 23, 8), level('max', null, 12)] },
};

const nine = Array.from({ length: 9 }, (_, index) => model(String(index), 20 + index, 5 + index, { used: true }));

for (const scenario of [
  { name: 'all subscriptions, with recommendations and unused alternatives', models: [base, costly, upgrade, saving, weak, beaten],
    points: ['base', 'costly', 'upgrade', 'saving', 'weak'], used: ['base', 'costly'], count: 2, anchor: 'base' },
  { name: 'nine used, including an explicitly selected ninth model', models: nine, selected: '8',
    points: nine.map(entry => entry.model.id), used: nine.map(entry => entry.model.id), count: 9, anchor: '8',
    unnamed: ['7'] },
  { name: 'one used, with named hollow alternatives and a beaten filler', models: [base, upgrade, saving, beaten],
    points: ['base', 'upgrade', 'saving', 'beaten'], used: ['base'], count: 1, anchor: 'base' },
  { name: 'beaten fillers stop at four points', models: [base, upgrade, saving, beaten, model('other beaten', 11, 9)],
    points: ['base', 'upgrade', 'saving', 'beaten'], used: ['base'], count: 1, anchor: 'base' },
  { name: 'subscription with a pair, even when the second model was unused', models: [base, costly, upgrade, saving], ids: ['base', 'upgrade'],
    points: ['base', 'upgrade'], used: ['base'], count: 1, anchor: 'base' },
  { name: 'subscription with a single model unfolds published levels', models: [single, costly], ids: ['base'],
    points: ['base:low', 'base:medium', 'base:high'], used: ['base:medium'], count: 1, anchor: 'base:medium' },
  { name: 'empty range falls back to most recently used in scope', models: [
    model('older', 30, 9, { lastUsedAt: 100 }), model('recent', 19, 4, { lastUsedAt: 200 }), model('outside', 40, 10, { lastUsedAt: 300 }),
  ], ids: ['older', 'recent'], points: ['recent', 'older'], used: [], count: 0, anchor: 'recent' },
  { name: 'empty range with no history falls back to strongest recommendation', models: [saving, upgrade, model('unscored', null, 1)],
    points: ['upgrade', 'saving'], used: [], count: 0, anchor: 'upgrade' },
  { name: 'empty subscription scope', models: [base, costly], ids: [],
    points: [], used: [], count: 0, anchor: undefined },
  { name: 'unscored used model cannot supply a plotted baseline', models: [model('unscored', null, 3, { used: true }), saving],
    points: ['saving'], used: [], count: 1, anchor: 'saving' },
]) {
  test(scenario.name, () => {
    const { points, base: anchor, usedCount } = buildModelsComparison(scenario.models, {
      subscriptionModelIds: scenario.ids && new Set(scenario.ids),
      selectedModelId: scenario.selected,
    });
    const id = point => scenario.ids?.length === 1 ? point.modelId + ':' + point.effort : point.modelId;
    assert.deepEqual(points.map(id), scenario.points);
    assert.deepEqual(points.filter(point => point.used).map(id), scenario.used);
    assert.deepEqual(points.filter(point => !point.named).map(id), scenario.unnamed ?? []);
    assert.equal(usedCount, scenario.count);
    assert.equal(anchor && id(anchor), scenario.anchor);
  });
}

for (const { name, models, verdict, stronger, cheaper } of [
  { name: 'cheapest stronger and strongest cheaper are independent selections', models: [base, costly, upgrade, saving, weak],
    verdict: 'stronger-cost-more', stronger: ['upgrade', 2, 1.2, false], cheaper: ['saving', -0.5, 0.8, true] },
  { name: 'a stronger cheaper option appears in both answers', models: [base, model('both', 22, 3), saving],
    verdict: 'stronger-cost-less', stronger: ['both', 2, 0.6, false], cheaper: ['both', 2, 0.6, false] },
  { name: 'a stronger equal-cost option does not qualify as cheaper', models: [base, model('same', 22, 5)],
    verdict: 'stronger-at-same-cost', stronger: ['same', 2, 1, false], cheaper: null },
  { name: '0.815 inclusive is close and gives no stronger answer', models: [base, model('close', 20.815, 4), weak],
    verdict: 'no-stronger', stronger: null, cheaper: ['close', 20.815 - 20, 0.8, true] },
  { name: 'past 0.815 is stronger', models: [base, model('above', 20.816, 6)],
    verdict: 'stronger-cost-more', stronger: ['above', 20.816 - 20, 1.2, false], cheaper: null },
  { name: 'no model with published ability and cost means no verdict', models: [model('unscored', null, 2)],
    verdict: null, stronger: null, cheaper: null },
]) {
  test(name, () => {
    const result = buildModelsComparison(models);
    const answer = entry => entry && [entry.point.modelId, entry.abilityDelta, entry.costRatio, entry.close];
    assert.equal(result.verdict, verdict);
    assert.deepEqual(Object.keys(result.answers), ['cheapestStronger', 'strongestCheaper']);
    assert.deepEqual(answer(result.answers.cheapestStronger), stronger);
    assert.deepEqual(answer(result.answers.strongestCheaper), cheaper);
  });
}
