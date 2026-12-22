// SPDX-License-Identifier: MIT
// Selecting a model nobody used (a hollow ring) behaves like a used model whose current effort is unknown: the plate
// is ★<tier>, the numbers are the engine's own (±0% / ×1.0 / ×1.0 at the baseline), and the knob rests on and turns
// from that tier. Without the engine's ladder for an unused model the knob had no baseline and nothing to turn.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fallbackLadder } from '../te-comparison-fixture.mjs';

globalThis.document = { createElement: () => ({ getContext: () => null }) };
const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { compare } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/comparison.js');
const { dialAngle } = await import('../../../cockpit/.tmp/compiled/src/skins/te/controls.js');

const now = Date.parse('2026-12-13T12:00:00Z');
const level = (effort, ability, cost, time, star = false) => ({ effort, label: effort, ability, cost, time, star });
const starred = { id: 'starred', name: 'Starred', developerId: 'openai', recommended: 'medium',
  efforts: [level('low', 30, 1, 20), level('medium', 40, 2, 30, true), level('high', 46, 3, 45)] };
const plain = { id: 'plain', name: 'Plain', developerId: 'openai', recommended: '',
  efforts: [level('low', 30, 1, 20), level('high', 46, 3, 45), level('max', 46, 4, 90)] };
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

test('previewing a higher tier shows the engine step, not a client computation', () => {
  const key = keyOf(data(published), 'starred');
  const html = compare({ ...screen, preview: 'high' }, key);
  const target = key.ladder.targets.find(entry => entry.effort === 'high');
  assert.deepEqual(cells(html), [`+${target.abilityPercent}%`, `×${target.costRatio.toFixed(1)}`, `×${target.speedRatio.toFixed(1)}`]);
});

test('an unused model with no ★ rests on the tier its page shows and has numbers', () => {
  const key = keyOf(data(published), 'plain');
  assert.equal(key.base, null);
  assert.equal(key.ladder.targets.find(target => target.costRatio === 1 && target.abilityPercent === 0)?.effort, 'high'); // the baseline: highest ability, the cheaper of the tie
  assert.ok(key.ladder.targets.length > 0);
  const html = compare(screen, key);
  assert.doesNotMatch(html, /★|Now/);
  assert.deepEqual(cells(html), ['±0%', '×1.0', '×1.0']);
});

test('without a published ladder the model is still listed (the knob then has nothing to turn)', () => {
  const key = keyOf(data([]), 'starred');
  assert.equal(key.ladder, undefined);
  assert.equal(key.base, null);
});
