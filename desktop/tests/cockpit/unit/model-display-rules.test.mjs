// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { SCENARIOS } from '../audit/open.mjs';
import { scenes, NOW } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { shortLabel } from '../../../cockpit/study/rocket-r1/short-label.js';
import { displayEffort, keyEffort, shortModelName } from '../../../cockpit/shared/runtime/model-display.js';

linkCompiledStudy();
const { modelKeys, quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
const { modelNameHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/label.js');

test('Rocket and TE retain the version and TE exposes the full name', () => {
  const vectors = JSON.parse(readFileSync(new URL('../../../cockpit/src/model-short-name-vectors.json', import.meta.url)));
  for (const [name, label, peers, withoutPeers] of vectors) {
    if (!peers) assert.equal(shortLabel(name), withoutPeers ?? label);
    assert.ok(modelNameHTML(name, peers ?? []).endsWith('>' + label + '</span>'));
    assert.ok(modelNameHTML(name, peers ?? []).includes('aria-label="' + name + '"'));
  }
  const name = 'DeepSeek V4.1 Flash 1017';
  assert.equal(shortModelName(name, [name, 'DeepSeek V4.1 Flash']), name);
  assert.equal(shortModelName(name, [name, name]), 'DeepSeek V4.1 Flash');
});

test('the no-star fallback is scored, costed and distinct from the key effort', () => {
  const levels = [
    { effort: 'low', ability: 90, cost: null },
    { effort: 'medium', ability: 62, cost: 2 },
    { effort: 'high', ability: 62, cost: 3 },
  ];
  assert.deepEqual(displayEffort(levels, ''), { effort: levels[1], isStar: false });
  assert.equal(keyEffort({ efforts: levels, recommended: '' }, null), null);
  assert.equal(keyEffort({ efforts: levels, recommended: 'high' }, null), 'high');
  assert.deepEqual(displayEffort(levels, 'high'), { effort: levels[2], isStar: true });
});

test('an empty engine scope falls back only to admitted per-source Usage without inventing a current tier', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const models = ['a', 'b', 'hidden'].map(id => ({ id, name: id, efforts: [], recommended: '' }));
  const row = { id: 'codex', consent: 'allowed', state: 'fresh' };
  const rows = [{ id: 'ref', row, consent: false, account: { subscriptionRef: 'ref' } }];
  const data = {
    subscriptions: [{ subscriptionRef: 'ref' }, { subscriptionRef: 'other' }],
    projection: { rows: [{ ...row, surfaces: ['dock'], accounts: [rows[0].account] }] },
    details: { publishedModels: models, effortComparisons: { today: [{ scope: 'ref', models: [] }, { scope: 'all', models: [] }] } },
    history: {
      coverage: 'local-history',
      subscriptions: [
        { subscriptionRef: 'ref', sources: [{ source: 'local' }, { source: 'mixed' }] },
        { subscriptionRef: 'other', sources: [{ source: 'mixed' }] },
      ],
      cost: { basis: 'api-list-price', currency: 'USD', models: { today: [
        { source: 'local', model: 'a', pricedTokens: 2, unpricedTokens: 3 },
        { source: 'local', model: 'b', pricedTokens: 0, unpricedTokens: 6 },
        { source: 'mixed', model: 'hidden', pricedTokens: 0, unpricedTokens: 100 },
      ] } },
    },
  };
  assert.deepEqual(modelKeys(data, rows, 'today', now, false).map(key => [key.model.id, key.current]), [['b', null], ['a', null]]);
  assert.deepEqual(modelKeys(data, rows, 'today', now, true), []);
  assert.deepEqual(modelKeys(data, rows, 'today', now, false, false), []);
  assert.deepEqual(modelKeys(data, [{ ...rows[0], consent: true }], 'today', now, false), []);
});

test('Models distinguishes an empty range from models without published tiers', () => {
  const unscored = { model: { id: 'a', name: 'A', efforts: [], recommended: '' }, current: null, base: null };
  assert.match(modelMap([], undefined, null, false, 'en').html, /No models used in this range/);
  assert.match(modelMap([unscored], unscored, null, false, 'en').html, /No published tiers/);
});

test('provider fixtures respect explicit unbound history and retain the legacy Usage fallback', async () => {
  const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
  const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
  const now = Date.parse(NOW);
  const blank = () => '';
  for (const id of ['provider-codex-unbound', 'provider-zcode-unbound']) {
    const spec = SCENARIOS[id];
    const data = spec.mut(scenes[spec.scene]().data);
    const rows = quotaRows(data, now);
    const [selected] = rows;
    const keysWithBindings = modelKeys(data, rows, '30d', now, false);
    assert.deepEqual(keysWithBindings, []);
    assert.ok(modelKeys(data, rows, '30d', now, true).some(key => key.model.id === spec.provider.model));
    const explicitWhere = whereHTML(data, rows, rows, selected, '30d', { locale: 'en' }, now, now, blank);
    assert.match(explicitWhere.top, /history can’t be linked to an account/i);
    assert.doesNotMatch(explicitWhere.top, /data-reading-owner=/);
    const explicitUsage = usageHTML(data, rows, rows, selected, keysWithBindings, now, now, '30d', 'en', blank, blank, blank);
    assert.match(explicitUsage.top, /can’t be linked to an account/);
    assert.doesNotMatch(explicitUsage.top, /data-reading-value=/);

    // Older engines supply verified source totals without session binding facts.
    delete data.history.usage.recent30d.bindings;
    const keys = modelKeys(data, rows, '30d', now, false);
    assert.equal(keys[0]?.model.id, spec.provider.model);
    const where = whereHTML(data, rows, rows, selected, '30d', { locale: 'en' }, now, now, blank);
    assert.match(where.top, id === 'provider-zcode-unbound' ? /ZCode history can’t be linked to an account/ : /Sessions can’t be linked to an account/);
    assert.doesNotMatch(where.top, /data-reading-owner=/);

    data.history.cost.models.recent30d.push({
      source: spec.provider.source, model: 'unknown', pricedTokens: 0, unpricedTokens: 123,
    });
    const usage = usageHTML(data, rows, rows, selected, keys, now, now, '30d', 'en', blank, blank, blank);
    assert.doesNotMatch(usage.top, /Unknown model/);
    assert.doesNotMatch(usage.top, /data-reading-value="123"/);
  }
});
