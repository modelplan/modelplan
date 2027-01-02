// SPDX-License-Identifier: MIT
// Selecting a model nobody used (a hollow ring) behaves like a used model whose current effort is unknown: the plate
// is ★<tier>, the numbers are the engine's own (±0% / ×1.0 / ×1.0 at the baseline), and the knob rests on and turns
// from that tier. Without the engine's ladder for an unused model the knob had no baseline and nothing to turn.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackLadder, withEffortComparisons } from '../te-comparison-fixture.mjs';

globalThis.document = { createElement: () => ({ getContext: () => null }) };
const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { compare } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/comparison.js');
const { dialAngle, paintDial, paintDot } = await import('../../../cockpit/.tmp/compiled/src/skins/te/controls.js');
const { stepDial } = await import('../../../cockpit/.tmp/compiled/src/skins/te/input.js');
const { conclusions } = await import('../quota-page-fixture.mjs');

const now = Date.parse('2026-12-13T12:00:00Z');
const level = (effort, ability, cost, time, star = false) => ({ effort, label: effort, ability, cost, time, star });
const starred = { id: 'starred', name: 'Starred', developerId: 'openai', recommended: 'medium',
  efforts: [level('low', 30, 1, 20), level('medium', 40, 2, 30, true), level('high', 46, 3, 45)] };
const plain = { id: 'plain', name: 'Plain', developerId: 'openai', recommended: '',
  efforts: [level('high', 40, 2, 30), level('xhigh', 46, 3, 45), level('max', 46, 4, 90)] };
const used = { ...starred, id: 'used', name: 'Used' };

const data = (ladders) => ({
  projection: { rows: [] },
  subscriptions: [{ subscriptionRef: 'sub1' }],
  details: {
    publication: { publicationId: 'p', models: [used, starred, plain] }, publishedModels: [], subscriptions: [{ subscriptionRef: 'sub1', reportedModels: ['used', 'starred', 'plain'] }],
    effortComparisons: { publicationId: 'p', ladders: [], fallbackLadders: ladders,
      today: [{ scope: 'all', models: [{ model: 'used', tokens: 10 }], otherModels: 0 }, { scope: 'sub1', models: [{ model: 'used', tokens: 10 }], otherModels: 0 }],
      recent7d: [], recent30d: [], truncated: false },
  },
});
const rows = [{ id: 'sub1', row: { id: 'codex' }, account: { subscriptionRef: 'sub1', plan: { id: 'plus' } } }];
const keyOf = (value, id) => modelKeys(value, rows, 'today', now, true, true, true).find(key => key.model.id === id);
const published = [used, starred, plain].map(fallbackLadder);

const screen = { preview: null, holdingDial: false, text: key => key, appearance: { locale: 'en' }, models: [] };
const cells = html => [...html.matchAll(/data-role="comparison-value">([^<]*)</g)].map(match => match[1]);

test('an unused ★ model carries the engine ladder: base is its ★ tier, current stays unknown', () => {
  const key = keyOf(data(published), 'starred');
  assert.equal(key.unused, true);
  assert.equal(key.current, null);
  assert.equal(key.base, 'medium');
  assert.deepEqual(key.ladder.efforts, ['low', 'medium', 'high']);
  assert.equal(dialAngle(key.base), dialAngle('medium'));
  assert.notEqual(dialAngle(key.base), dialAngle('high'));
});

test('selecting it reads ★M, ±0% ×1.0 ×1.0, and never "Now"', () => {
  const html = compare(screen, keyOf(data(published), 'starred'));
  assert.match(html, /<span class="te-badge">[^<]*<i class="star">★<\/i>/);
  assert.doesNotMatch(html, /Now|current/);
  assert.deepEqual(cells(html), ['±0%', '×1.0', '×1.0']);
});

test('#4218: only a listed model outside Models leads from its comparison name', () => {
  const original = keyOf(data(published), 'starred');
  const key = { ...original, model: { ...original.model, id: 'a&b', name: 'A & B' } };
  const deck = { ...screen, screenPage: 0, models: [key], chartModels: [key] };
  for (const screenPage of [0, 1, 2]) {
    for (const preview of [null, 'high']) {
      const html = compare({ ...deck, screenPage, preview }, key);
      assert.match(html, /data-lead="model-comparison" data-model="a&amp;b"/);
      assert.match(html, /class="te-lead-name"[^>]*><span class="te-name te-compare-name"[^>]*aria-label="A &amp; B"/);
      assert.match(html, /class="te-lead-mark"/);
    }
  }
  for (const state of [{ screenPage: 3 }, { chartModels: [] }, { chartModels: [{ ...key, unlisted: true }] },
    { chartModels: [{ ...key, chartExcluded: true }] }]) {
    const html = compare({ ...deck, ...state }, key);
    assert.match(html, /class="te-name te-compare-name"/);
    assert.doesNotMatch(html, /data-lead|te-lead-mark/);
  }
});

test('#4646: a model without a Models entry keeps a plain name, with nothing to focus or press', () => {
  const original = keyOf(data(published), 'starred');
  const scoreless = { ...original, base: null, ladder: undefined, model: { ...original.model, efforts: [], recommended: '' } };
  for (const key of [{ ...scoreless, unlisted: true }, { ...scoreless, chartExcluded: true }]) {
    for (const locale of ['en', 'zh-CN']) {
      const html = compare({ ...screen, appearance: { locale }, screenPage: 0, models: [key], chartModels: [key] }, key);
      assert.doesNotMatch(html, /data-lead|te-lead-|tabindex|<button|role="link"/);
      // No entry means no words from Models: the three places stay empty, and no tier is named.
      assert.deepEqual(cells(html), ['—', '—', '—']);
      assert.doesNotMatch(html, /te-badge|comparison-now|te-no-score| vs |比 /);
    }
  }
});

test('#4646: before any key press, a model that Models leaves off the chart already has no link', () => {
  const value = data(published);
  value.details.subscriptions[0].reportedModels = ['starred', 'plain'];
  // The keys as Quota reads them: no unused catalogue entry is asked for, and the knob can still open a comparison.
  const keys = modelKeys(value, rows, 'today', now, true, true, false, false, true);
  const gone = keys.find(key => key.model.id === 'used');
  assert.equal(gone.chartExcluded, true);
  for (const preview of [null, 'high']) {
    const html = compare({ ...screen, preview, screenPage: 0, models: keys, chartModels: keys }, gone);
    assert.doesNotMatch(html, /data-lead|te-lead-mark/);
  }
});

test('#4646: a listed model without figures keeps its link and says what Models says, with no number', () => {
  const original = keyOf(data(published), 'starred');
  const unscored = efforts => ({ ...original, base: null, ladder: undefined,
    model: { ...original.model, efforts, recommended: '' } });
  const bare = { effort: 'high', label: 'high', ability: null, cost: 2, time: 30, star: false };
  for (const [locale, sentence] of [['en', 'No score yet; usage still counts'], ['zh-CN', '暂无分数，用量照常统计']]) {
    for (const key of [unscored([]), unscored([bare])]) {
      const html = compare({ ...screen, appearance: { locale }, screenPage: 0, models: [key], chartModels: [key] }, key);
      assert.match(html, /data-lead="model-comparison" data-model="starred"/);
      assert.match(html, /class="te-lead-mark"/);
      assert.ok(html.includes(`<p data-role="te-no-score">${sentence}</p>`));
      assert.deepEqual(cells(html), []);
      assert.doesNotMatch(html, /te-comparison"|te-bar|—|×/);
    }
  }
});

test('#4646: a former score keeps the Models words for it, never "no score yet"', () => {
  const original = keyOf(data(published), 'starred');
  const key = { ...original, base: null, ladder: undefined, model: { ...original.model, efforts: [], recommended: '',
    earlierScore: { asOf: '2026-05-06', effort: 'high', ability: 41 } } };
  const html = compare({ ...screen, screenPage: 0, models: [key], chartModels: [key] }, key);
  assert.match(html, /data-lead="model-comparison"/);
  assert.match(html, /Earlier benchmark, 2026-05-06; not comparable with new scores/);
  assert.match(html, /Ability 41 · Cost — · Speed —/);
  assert.match(html, /Cost, speed, other levels and the former recommendation were not published\./);
  assert.doesNotMatch(html, /No score yet|comparison-value/);
});

test('#4646: a scored model keeps its three places while the engine has sent no ladder', () => {
  const original = keyOf(data(published), 'starred');
  const key = { ...original, base: null, ladder: undefined };
  const html = compare({ ...screen, screenPage: 0, models: [key], chartModels: [key] }, key);
  assert.deepEqual(cells(html), ['—', '—', '—']);
  assert.doesNotMatch(html, /te-no-score/);
});

test('previewing a higher tier shows the engine step, not a client computation', () => {
  const key = keyOf(data(published), 'starred');
  const html = compare({ ...screen, preview: 'high' }, key);
  const target = key.ladder.targets.find(entry => entry.effort === 'high');
  assert.deepEqual(cells(html), [`+${target.abilityPercent}%`, `×${target.costRatio.toFixed(1)}`, `×${target.speedRatio.toFixed(1)}`]);
});

test('#4136: the Quota knob compares the recorded tier with itself and preserves missing measures', () => {
  const feed = withEffortComparisons(data(published), [{
    subscriptionRef: 'sub1', model: used.id, effort: 'high', source: 'codex',
    lastObservedAt: '2026-12-13T11:55:00Z', totalTokens: 10,
  }]);
  const key = keyOf(feed, used.id);
  const deck = { ...screen, screenPage: 0, modelID: used.id, models: [key], hardware: true,
    root: { dataset: {} }, refresh() {} };
  const lower = () => conclusions(deck, undefined, [], now, false);
  stepDial(deck, -1);
  assert.equal(deck.preview, 'medium');
  stepDial(deck, 1);
  assert.equal(deck.preview, 'high');
  assert.deepEqual(cells(lower()), ['±0%', '×1.0', '×1.0']);
  assert.match(lower(), /now H/);
  key.ladder.targets.find(target => target.effort === 'high').speedRatio = null;
  assert.deepEqual(cells(lower()), ['±0%', '×1.0', '—']);
  assert.equal(key.current, 'high');
  assert.equal(key.model.recommended, 'medium');
  deck.screenPage = 3;
  stepDial(deck, -1);
  stepDial(deck, 1);
  assert.equal(deck.preview, null);
});

test('an unused model with no ★ rests at XH, previews MAX and returns without claiming a current effort', () => {
  const key = keyOf(data(published), 'plain');
  assert.equal(key.current, null);
  assert.deepEqual(key.ladder.baseline, { effort: 'xhigh', basis: 'fallback' });
  const attributes = new Map();
  const output = { dataset: {}, getAttribute: name => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value), querySelector: () => null };
  const button = { setAttribute() {} };
  const lamps = ['H', 'XH', 'MAX'].map(level => ({ dataset: { level }, classes: new Map() }));
  for (const lamp of lamps) lamp.classList = { toggle: (name, on) => lamp.classes.set(name, on) };
  const style = new Map();
  const face = { style: { setProperty: (name, value) => style.set(name, value) }, querySelectorAll: () => lamps };
  const deck = { ...screen, modelID: 'plain', models: [key], hardware: true,
    get: id => id === 'te-dot' ? output : button, buttons: () => [],
    root: { querySelector: () => face, querySelectorAll: () => [] }, refresh() {} };
  const paint = () => paintDot(deck, key, paintDial(deck, key));
  const settled = () => {
    const html = compare(deck, key);
    assert.equal(deck.preview, null);
    assert.equal(style.get('--te-detent'), '60deg');
    assert.doesNotMatch(html, /★|Now/);
    assert.deepEqual(cells(html), ['±0%', '×1.0', '×1.0']);
    assert.ok(lamps.every(lamp => !lamp.classes.get('observed') && !lamp.classes.get('preview')));
  };

  paint();
  settled();
  stepDial(deck, 1);
  paint();
  assert.equal(deck.preview, 'max');
  assert.equal(style.get('--te-detent'), '120deg');
  assert.ok(lamps[2].classes.get('preview'));
  assert.ok(lamps.every(lamp => !lamp.classes.get('observed')));
  assert.match(attributes.get('aria-label'), /Preview.*MAX/);
  assert.doesNotMatch(attributes.get('aria-label'), /Now|Current|★/i);
  stepDial(deck, -1);
  paint();
  settled();
});

test('without a published ladder the model is still listed (the knob then has nothing to turn)', () => {
  const key = keyOf(data([]), 'starred');
  assert.equal(key.ladder, undefined);
  assert.equal(key.base, null);
});
