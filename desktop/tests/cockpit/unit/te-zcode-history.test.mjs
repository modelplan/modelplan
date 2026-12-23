// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { modelKeys } from '../../../cockpit/.tmp/compiled/src/skins/te/quota.js';
import { modelMap } from '../../../cockpit/.tmp/compiled/src/skins/te/models.js';
import { usageHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/usage.js';
import { whereHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/where.js';
import { renderHomeUsage } from '../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js';

globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const now = new Date(2026, 11, 17, 12).getTime();
const row = { id: 'zai-account', account: { subscriptionRef: 'zai-account' },
  row: { id: 'zai', name: { en: 'ZCode', zh: 'ZCode' } }, consent: false };
const costRow = (model, tokens, source = 'zcode') => ({ model, source, pricedTokens: 0, unpricedTokens: tokens });
const published = (id, name, efforts) => ({ id, name, efforts, recommended: 'max' });
const tier = { effort: 'max', label: 'Max', ability: 90, cost: 1, time: null };
const fixture = () => ({
  subscriptions: [{ subscriptionRef: row.id }],
  history: { coverage: 'local-history',
    subscriptions: [{ subscriptionRef: row.id, sources: [{ source: 'zcode' }] }],
    cost: { basis: 'api-list-price', currency: 'USD', daily: [], hourly: [], models: { today: [], recent7d: [], recent30d: [
      costRow('glm', 125_000_000), costRow('glm-5.4', 1_900_000_000),
      costRow('glm-5.3-flash', 75_000_000), costRow('unknown', 9_000_000_000),
      costRow('glm', 9_000_000_000, 'codex'),
    ] } },
    usage: { measure: 'total-tokens', recent30d: { sessions: [], projects: [], subscriptionProjects: [],
      otherSessions: { count: 0 }, otherProjects: { count: 0 } } },
  },
  details: { publication: { publicationId: 'test', models: [
    published('glm-5.4', 'GLM-5.4', [tier]), published('glm', 'GLM-5.3', [tier]),
    published('glm-5.3-flash', 'GLM-5.3-Flash', [tier]),
  ] }, effortComparisons: { publicationId: 'test', today: [], recent7d: [], recent30d: [],
    ladders: [], fallbackLadders: [] } },
});
const keys = (data, range = '30d', currentDay = true, member = row) => modelKeys(data, [member], range, now, false, currentDay);
const where = (data, selected = row, at = now, range = '30d') =>
  whereHTML(data, [row], [row], selected, range, { locale: 'en' }, at, now, () => '');

test('#2095 a subscription without session-ranked models uses its Usage models for keys and the chart', () => {
  const data = fixture();
  const blank = () => '';
  const usage = usageHTML(data, [row], [row], row, [], now, now, '30d', 'en', blank, blank, blank);
  const usedIDs = [...usage.top.matchAll(/data-reading="usage:30d:zai-account:([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(usedIDs, ['glm-5.4', 'glm', 'glm-5.3-flash']);
  const models = keys(data);
  assert.deepEqual(models.map(key => [key.model.id, key.current]), usedIDs.map(id => [id, null]));
  assert.deepEqual(models[0].ladder.efforts, ['max']);
  assert.match(modelMap(models, models[0], null, false, 'en').html, /GLM-5\.4/);
  assert.deepEqual(keys(data, '7d'), []);
  assert.deepEqual(keys(data, '30d', false), []);
  assert.deepEqual(keys(data, '30d', true, { ...row, consent: true }), []);
  assert.deepEqual(keys(data, '30d', true, { ...row, account: undefined }), []);
  data.subscriptions.push({ subscriptionRef: 'another-account' });
  data.history.subscriptions.push({ subscriptionRef: 'another-account', sources: [{ source: 'zcode' }] });
  assert.deepEqual(keys(data), [], 'ambiguous source binding must not contribute');
});

test('#2095 session-ranked models take precedence and live-only models remain available', () => {
  const data = fixture();
  const comparisons = data.details.effortComparisons;
  const ranked = { scope: row.id, models: [], liveModels: [{ model: 'glm-5.3-flash', current: { effort: 'max' } }] };
  comparisons.ladders.push({ model: 'glm-5.3-flash', current: 'max', efforts: ['max'], targets: [] });
  comparisons.recent30d.push(ranked);
  assert.deepEqual(keys(data).map(key => key.model.id), ['glm-5.4', 'glm', 'glm-5.3-flash']);
  assert.deepEqual(keys(data).map(key => key.current), [null, null, 'max']);
  ranked.models.push({ model: 'glm' });
  assert.deepEqual(keys(data).map(key => key.model.id), ['glm', 'glm-5.3-flash']);
});

test('#2095 Destination explains imported and unbound ZCode history without listing it under an account', () => {
  const data = fixture(), usage = data.history.usage.recent30d;
  assert.match(where(data).top, /ZCode history can’t be linked to an account/);
  assert.doesNotMatch(where(data).top, /No sessions recorded/);
  usage.sessions.push({ source: 'zcode', subscriptionRef: null, tokens: { total: 8 } });
  usage.sessions.push({ source: 'codex', subscriptionRef: null, tokens: { total: 8 } });
  assert.match(where(data, null).top, /1 unassigned session/);
  assert.doesNotMatch(where(data).top, /role="row"/);
  usage.otherSessions.count = 1;
  assert.match(where(data).top, /At least 1 unassigned session/);
  usage.subscriptionProjects.push({ subscriptionRef: row.id, sessionCount: 1 });
  assert.doesNotMatch(where(data).top, /ZCode history/, 'a known bound session may have been capped');
  usage.subscriptionProjects.pop();
  data.history.subscriptions[0].sources = [];
  assert.doesNotMatch(where(data).top, /ZCode history/);
});

test('#2095 Destination preserves the session cap notice for older snapshots', () => {
  const data = fixture(), usage = data.history.usage.recent30d;
  delete usage.subscriptionProjects;
  usage.otherSessions.count = 1;
  const { top } = where(data);
  assert.match(top, /More sessions fall outside this list/);
  assert.doesNotMatch(top, /ZCode history can’t be linked to an account/);
});

test('#2095 Destination does not count zero unassigned sessions for imported history', () => {
  const data = fixture();
  const binding = (reason, sessions) => ({ source: 'zcode', subscriptionRef: null, state: 'unbound', reason, sessions });
  data.history.usage.recent30d.bindings = [binding('imported_without_session', 0)];
  for (const selected of [row, null]) {
    const { top } = where(data, selected);
    assert.match(top, /ZCode history can’t be linked to an account · Imported without session identity/);
    assert.doesNotMatch(top, /unassigned session/);
  }
  data.history.usage.recent30d.bindings.push(binding('signed_out_at_read', 1));
  assert.match(where(data).top, /account · 1 unassigned session · Imported/);
  data.history.usage.recent30d.bindings.push(binding('before_cutoff', 1));
  assert.match(where(data).top, /account · 2 unassigned sessions · Imported/);
});

test('#2095 Models distinguishes an empty range from used models without published tiers', () => {
  assert.match(modelMap([], undefined, null, false, 'en').html, /No models used in this range/);
  assert.match(modelMap([], undefined, null, false, 'en', 'Local history <unavailable>').html,
    /Local history &lt;unavailable&gt;/);
  const unlisted = { model: published('unlisted', 'Unlisted', []), current: null, base: null };
  assert.match(modelMap([unlisted], unlisted, null, false, 'en').html, /No published tiers/);
  const unscored = { ...unlisted, model: published('glm', 'GLM-5.3', [{ ...tier, cost: null }]) };
  assert.match(modelMap([unscored], unscored, null, false, 'en').html, /No chart data/);
});

test('#2095 Quota describes measured zero usage as local in both languages', () => {
  const data = fixture(), measured = { state: 'measured', tokens: 0, unit: 'total' };
  data.history.subscriptions[0].usage = { today: measured, recent7d: measured, recent30d: measured };
  for (const [locale, label] of [['en', 'None on this Mac'], ['zh-CN', '本机未用']]) {
    const { column } = renderHomeUsage({ appearance: { locale }, range: 'today', model: { data }, rows: [row] }, true, now);
    assert.ok(column(row).includes(label));
  }
});
