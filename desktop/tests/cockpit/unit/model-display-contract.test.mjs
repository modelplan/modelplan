// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const src = '../../../cockpit/.tmp/compiled/src/';
const { comparisonOf, projectModelChart, projectModels } = await import(src + 'display/model-facts.js');
const { comparisonPoints } = await import(src + 'skins/te/models.js');

const now = Date.parse('2026-12-18T12:00:00Z');
const rows = [{ id: 'shown', account: { subscriptionRef: 'shown' } }];
const options = { rows, range: 'today', now, currentDay: true, all: true, onModels: true,
  showAll: false, entering: false, previousUnused: false, pickedModelID: 'm9', modelID: 'm1' };
const publishedModels = Array.from({ length: 9 }, (_, i) => ({
  id: 'm' + (i + 1), name: 'Model ' + (i + 1), recommended: i === 8 ? '' : 'high',
  efforts: [{ effort: 'high', label: 'High', ability: 80 - i, cost: i + 1, time: null, provisional: i === 0 }],
}));

function projected() {
  const session = (model, subscriptionRef, totalTokens, modelDisplay) => ({
    model, subscriptionRef, totalTokens, modelDisplay, sessionRef: String(totalTokens),
    source: 'codex', lastObservedAt: new Date(now).toISOString(),
  });
  const data = {
    subscriptions: ['shown', 'hidden'].map(subscriptionRef => ({ subscriptionRef })),
    projection: { rows: [] },
    details: { publishedModels, sessions: [
      ...publishedModels.map(({ id }, i) => session(id, 'shown', 100 - i)),
      session('unknown', 'shown', 1, 'Safe@ Name'), session('unknown', 'hidden', 999, 'Hidden'),
    ] },
  };
  const page = projectModels(data, options);
  return { ...page, ...projectModelChart(data, rows, false, 'today', now, page.chartModels, new Set()) };
}

test('the selected ninth model has a name on the chart, with no invented observation or star', () => {
  const { modelID, keys, facts } = projected();
  assert.equal(modelID, 'm9');
  const selected = keys[8];
  assert.deepEqual([selected.observedEffort, selected.recommendedEffort, selected.chartEffort], [null, null, 'high']);
  const chart = comparisonPoints(keys, selected, false, facts);
  assert.equal(chart.named.size, 8);
  assert.ok(chart.named.has(selected));
  assert.deepEqual([...chart.named].map(key => key.model.id),
    comparisonOf(keys, modelID, false, facts).points.filter(point => point.named).map(point => point.modelId));
});

test('a provisional point stays out of cross-model answers and only admitted unlisted usage is named', () => {
  const { keys, facts } = projected();
  assert.equal(keys[0].provisional, true);
  assert.equal(comparisonOf(keys, 'm1', false, facts).verdict, null);
  assert.deepEqual(keys.filter(key => key.publicationStatus === 'unlisted').map(key => [key.fullName, key.usage]),
    [['Safe Name', 'used']]);
});
