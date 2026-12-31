// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const src = '../../../cockpit/.tmp/compiled/src/';
const { comparisonOf, projectModelChart, projectModels } = await import(src + 'display/model-facts.js');
const { comparisonPoints } = await import(src + 'skins/te/models.js');
const { displayPages } = await import(src + 'display/pages.js');
const { createModelsPage } = await import(src + 'skins/te/pages/models.js');
const { teConsentWords } = await import(src + 'strings/te/consent.js');
const { teUsageWords } = await import(src + 'strings/te/usage.js');
const { quotaRows } = await import(src + 'display/quota.js');
const { engineProviders } = await import('../fidelity/fixtures.mjs');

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

test('selected history permission comes from the projection and reaches the actual Models page', () => {
  const selected = { id: 'shown', row: { id: 'codex', name: { en: 'Codex' } } };
  const detected = [{ id: 'codex', historyConsentPending: true }];
  const pages = displayPages();
  const v = { model: pages, selected, rows: [selected], models: [], appearance: { locale: 'en' }, now, range: 'today' };
  const chart = pages.chart(v, v.range, detected, { showAll: false, wireframe: false });
  assert.equal(chart.offerHistory, true);
  assert.equal(pages.chart({ ...v, selected: undefined }, v.range, detected).offerHistory, false);
  const rendered = createModelsPage().render({ detected: [], screenPage: 3, local: name => name.en,
    preview: null, tapeHome: null }, { ...v, model: { ...pages, chart: () => chart } });
  assert.equal(rendered.top, '');
  assert.equal(rendered.lower, `<div class="te-focused-consent"><p>${teConsentWords.en.historyNotAllowed}</p><button type="button" class="te-outline" data-primary data-act="history-consent">${teConsentWords.en.allowHistory}</button></div>`);
});

test('the projection selects the flat chart base without lighting a key or claiming unread use', () => {
  const { chartModels } = projected();
  const pages = displayPages();
  const v = { rows, models: [], chartModels, appearance: { locale: 'en' }, now, range: 'today' };
  const chart = pages.chart(v, v.range, [], { showAll: false, wireframe: false });
  assert.ok(chart.key);
  assert.equal(chart.key.model.id, chart.comparison.base.modelId);
  assert.equal(chart.facts.chartOnly, true);
  assert.equal(chart.facts.read, false);
  assert.equal(chart.missing[0].fullName, 'Safe Name');
  assert.equal(pages.chart(v, v.range, [], { showAll: false, wireframe: true }).key, undefined);
});

test('a tick past local midnight drops today’s tool count and dates retained counts', () => {
  const today = new Date(2026, 11, 18, 23, 59).getTime();
  const selected = { id: 'shown', row: { id: 'cursor' }, account: { subscriptionRef: 'shown' } };
  const count = { tokens: 42, measure: 'reader-total' };
  const data = {
    calculatedOn: '2026-12-18', subscriptions: [{ subscriptionRef: 'shown' }],
    projection: { rows: [{ id: 'cursor', surfaces: ['dock'], accounts: [selected.account] }] },
    details: { publishedModels },
    history: { coverage: 'local-history', subscriptions: [],
      usage: { measure: 'total-tokens', recent7d: { subscriptionProjects: [{
        subscriptionRef: 'shown', models: [{ model: 'm1', tokens: 42, lastObservedAt: new Date(today).toISOString() }],
      }] } },
      localCounts: [{ source: 'cursor', subscriptionRef: null, availability: 'ok', today: count, recent7d: count }] },
  };
  const pages = displayPages(data);
  const v = { selected, rows: [selected], models: [], appearance: { locale: 'en' } };
  const chart = (now, range) => pages.chart({ ...v, now }, range, []);
  assert.match(chart(today, 'today').toolUse, /42/);
  assert.equal(chart(today + 60_000, 'today').toolUse, '');
  assert.ok(chart(today + 60_000, '7d').toolUse.includes(teUsageWords.en.asOf.replace('{date}', 'Dec 18')));
  const keys = now => pages.models({ ...options, rows: [selected], range: '7d', now, all: false, onModels: false,
    pickedModelID: '', modelID: '' }).models;
  assert.deepEqual(keys(today).map(key => key.model.id), ['m1']);
  assert.deepEqual(keys(today + 60_000), []);
});

test('the Go comparison capture keeps its model identities and published stars on the unfolded page', () => {
  const data = engineProviders()['codex-comparison'].display;
  const now = new Date(2026, 10, 4, 12).getTime();
  const rows = quotaRows(data, now);
  const pages = displayPages(data);
  const appearance = { locale: 'en' };
  const original = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  try {
    for (const [pickedModelID, star] of [['gpt-contract-05', false], ['gpt-contract-06', true]]) {
      const state = pages.models({ ...options, rows, now, pickedModelID });
      const modelKey = state.models.find(key => key.model.id === state.modelID);
      const v = { ...state, model: pages, rows, modelKey, appearance, now, range: 'today', preview: 'high' };
      const chart = pages.chart(v, v.range, [], { unfolded: true });
      assert.equal(chart.key.model.id, pickedModelID);
      assert.equal(!!chart.key.recommendedEffort, star);
      const page = createModelsPage().render({ ...state, screenPage: 3, detected: [], appearance,
        preview: v.preview, text: word => word }, v);
      // The unfolded ladder replaces the selected point. The other points keep their original action indices.
      const points = [...page.top.matchAll(/data-model-id="([^"]+)" data-act="chart-model:(\d+)"/g)];
      assert.equal(points.length, chart.keys.length - 1);
      for (const [, id, index] of points) {
        assert.equal(chart.keys[Number(index)].model.id, id);
        assert.notEqual(id, pickedModelID);
      }
      assert.equal(page.top.includes('data-role="te-recommended-point"'), star);
    }
  } finally {
    globalThis.document = original;
  }
});
