// SPDX-License-Identifier: MIT
// #2098: what the entry view of the Models page reads, apart from its drawing (the browser cases read that).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';
import { capture } from '../fixture.mjs';

linkCompiledStudy();
const src = '../../../cockpit/.tmp/compiled/src/';
const { modelTeaching, modelUsage, comparisonOf, entryLower, historyRead, unreadUnknown, unscoredCount, projectModels, projectModelChart } = await import(src + 'skins/te/models-entry.js');
const { modelKeys, selectedModelID, quotaRows } = await import(src + 'skins/te/quota.js');
const { compare } = await import(src + 'skins/te/overlays/comparison.js');
const { createModelsPage } = await import(src + 'skins/te/pages/models.js');
const { setHiddenMembers } = await import(src + 'members.js');
const { act, allowsAction } = await import(src + 'skins/te/input.js');

const now = Date.parse('2026-11-04T12:30:00Z');
const [first, second] = ['00000000000000b0', '00000000000000b1'];
const row = ref => ({ id: ref, account: { subscriptionRef: ref } });
const session = (model, subscriptionRef, effort, lastObservedAt) => ({ source: 'codex', model, subscriptionRef, effort, lastObservedAt });
const data = sessions => ({
  subscriptions: [{ subscriptionRef: first }, { subscriptionRef: second }],
  projection: { rows: [first, second].map(ref => ({ id: 'codex', surfaces: ['dock'],
    accounts: [{ subscriptionRef: ref, accountLocator: ref, route: 'unknown', valueState: 'current' }] })) },
  details: { recentSessions: sessions },
});
const sessions = [
  session('old', first, 'low', '2026-10-01T12:00:00Z'),
  session('now', first, 'high', '2026-11-04T12:00:00Z'),
  session('other', second, 'max', '2026-11-04T12:10:00Z'),
  session('unbound', null, 'medium', '2026-11-04T12:20:00Z'),
  session('future', first, 'medium', '2026-11-05T00:00:00Z'),
];

test('last use reaches before the range, the levels do not, and one subscription reads only its own', () => {
  const all = modelUsage(data(sessions), [row(first), row(second)], false, 'today', now);
  assert.deepEqual([...all.lastUsedAt.keys()].sort(), ['now', 'old', 'other', 'unbound']);
  assert.deepEqual([...all.usedEfforts.keys()].sort(), ['now', 'other', 'unbound']);
  const one = modelUsage(data(sessions), [row(first)], true, 'today', now);
  assert.deepEqual([...one.lastUsedAt.keys()].sort(), ['now', 'old']);
});

test('a hidden subscription lends the All page no use and no level', () => {
  setHiddenMembers([second]);
  try {
    const all = modelUsage(data(sessions), [row(first)], false, '30d', now);
    // An unbound record may be the hidden subscription's, so it is left out as well.
    assert.deepEqual([...all.lastUsedAt.keys()].sort(), ['now', 'old']);
  } finally { setHiddenMembers([]); }
});

function admissionFeed() {
  const feed = data([]);
  const [visible, hidden] = feed.projection.rows;
  hidden.id = 'zai';
  hidden.surfaces = ['menu', 'settings'];
  const rows = [{ id: first, row: visible, account: visible.accounts[0] }];
  const model = (id, developerId) => ({ id, name: id, developerId, recommended: 'medium', efforts: [level('medium', 20, 1)] });
  feed.details.publishedModels = [model('own', 'openai'), model('foreign', 'zhipuai'), model('recorded', 'zhipuai')];
  return { feed, rows };
}

test('D391 an unticked subscription contributes no models; its live and recorded sessions add none', () => {
  const { feed, rows } = admissionFeed();
  const at = '2026-11-04T12:20:00Z';
  const foreign = { ...session('foreign', null, 'high', at), source: 'zcode', sessionRef: 'a' };
  feed.details.sessions = [{ ...foreign, state: 'running' }];
  feed.details.recentSessions = [
    { ...foreign, model: 'recorded', sessionRef: 'b' },
    { ...foreign, model: 'unknown', modelDisplay: 'GLM-5.3', sessionRef: 'c' },
    { ...session('own', null, 'medium', at), sessionRef: 'd' },
  ];
  const keys = modelKeys(feed, rows, '30d', now, true);
  assert.deepEqual(keys.map(key => key.model.id), ['own']);
  assert.deepEqual([...modelUsage(feed, rows, false, '30d', now).usedEfforts.keys()], ['own']);
  assert.equal(selectedModelID('', [...keys, key('foreign', [])], feed, rows, true, now), 'own');
});

test("D391 history usage of an unticked developer adds no fader; a ticked developer's ranked model still leads", () => {
  const { feed, rows } = admissionFeed();
  const observation = (model, tokens) => ({ model, tokens, effort: 'medium', lastObservedAt: '2026-11-04T12:20:00Z' });
  const unboundModels = [observation('foreign', 8000), observation('own', 1000)];
  feed.history = { coverage: 'local-history', usage: { measure: 'total-tokens', recent30d: { unboundModels } } };
  const ids = () => modelKeys(feed, rows, '30d', now, true).map(key => key.model.id);
  assert.deepEqual(ids(), ['own']);
  assert.deepEqual([...modelUsage(feed, rows, false, '30d', now).lastUsedAt.keys()], ['own']);
  feed.details.effortComparisons = { recent30d: [{ scope: 'all', models: unboundModels }] };
  assert.deepEqual(ids(), ['own']);
});

test('D391 with no ticked subscription, history usage adds no model at all', () => {
  const { feed } = admissionFeed();
  feed.projection.rows[0].surfaces = ['menu', 'settings'];
  const window = { unboundModels: [{ model: 'own', tokens: 1000, effort: 'medium', lastObservedAt: '2026-11-04T12:20:00Z' }] };
  feed.history = { coverage: 'local-history', usage: { measure: 'total-tokens', recent7d: window, recent30d: window } };
  for (const range of ['7d', '30d']) {
    assert.deepEqual(modelKeys(feed, [], range, now, true, true, true, true, true), []);
    assert.equal(modelUsage(feed, [], false, range, now).lastUsedAt.size, 0);
  }
});

test('D391 a scored model outside the listed set gets no usage-only row; an unscored or unlisted one still does', () => {
  const { feed, rows } = admissionFeed();
  feed.details.publishedModels.push({ id: 'plain', name: 'Plain', efforts: [], recommended: '' });
  const record = (model, modelDisplay) => ({ model, modelDisplay, tokens: 1000, effort: null, lastObservedAt: '2026-11-04T12:20:00Z' });
  feed.history = { coverage: 'local-history', usage: { measure: 'total-tokens', recent30d: {
    unboundModels: [record('foreign')], subscriptionProjects: [{ subscriptionRef: first,
      models: [record('plain'), record('unknown', 'New name')] }],
  } } };
  assert.deepEqual(modelKeys(feed, rows, '30d', now, true).map(key => key.model.id), ['plain', 'unlisted:New name']);
});

// The codex comparison feed beside an unrelated subscription without the Dock surface: the engine's All ranking then
// needs evidence, and the visible subscription's own scope is that evidence.
async function besideUnticked(entry, inOwnScope = true) {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const feed = engineProviders()['codex-comparison'].display;
  const instant = Date.parse('2026-11-04T12:00:00Z');
  const ref = feed.subscriptions[0].subscriptionRef;
  const other = structuredClone(feed.projection.rows[0]);
  other.id = 'zai';
  other.surfaces = ['menu', 'settings'];
  other.accounts[0].subscriptionRef = 'fedcba9876543210';
  feed.projection.rows.push(other);
  feed.subscriptions.push({ subscriptionRef: 'fedcba9876543210', accounts: [{ tool: other.id, account: other.accounts[0] }] });
  const comparisons = feed.details.effortComparisons;
  const recorded = { tokens: 100, ...entry, current: { effort: 'medium', observedAt: '2026-11-04T11:59:00Z' } };
  const own = comparisons.recent30d.find(scope => scope.scope === ref);
  comparisons.recent30d.find(scope => scope.scope === 'all').models.push(recorded);
  if (inOwnScope) own.models.push(recorded);
  const rows = quotaRows(feed, instant);
  const read = () => {
    const keys = modelKeys(feed, rows, '30d', instant, true);
    return { keys: keys.map(key => key.model.id), selected: selectedModelID('', keys, feed, rows, true, instant),
      lastUsedAt: modelUsage(feed, rows, false, '30d', instant).lastUsedAt.get(entry.model) };
  };
  return { feed, comparisons, own, ref, recorded, read, at: Date.parse(recorded.current.observedAt) };
}

test('D391 a capped visible scope keeps its unlisted historical model listed and selectable', async () => {
  const { own, read } = await besideUnticked({ model: 'unknown', modelDisplay: 'Codex history' });
  own.otherModels = 1;
  const { keys, selected } = read();
  assert.ok(keys.includes('unlisted:Codex history'));
  assert.equal(selected, 'unlisted:Codex history');
});

function retire(feed) {
  feed.details.publishedModels = [...feed.details.publishedModels ?? [], { id: 'gpt-retired', name: 'Retired',
    developerId: 'zhipuai', recommended: 'medium', efforts: [level('medium', 20, 1)] }];
}

test('D391 an unrelated unticked subscription leaves a retired model its key, selection and last use', async () => {
  const { feed, read, at } = await besideUnticked({ model: 'gpt-retired' });
  retire(feed);
  const { keys, selected, lastUsedAt } = read();
  assert.ok(keys.includes('gpt-retired'));
  assert.equal(selected, 'gpt-retired');
  assert.equal(lastUsedAt, at);
});

test('D391 a dropped visible scope leaves the history record of that subscription as evidence', async () => {
  const { feed, comparisons, ref, recorded, read } = await besideUnticked({ model: 'gpt-retired' }, false);
  retire(feed);
  comparisons.truncated = true;
  comparisons.recent30d = comparisons.recent30d.filter(scope => scope.scope !== ref);
  assert.ok(!read().keys.includes('gpt-retired'), 'the All ranking alone is no evidence');
  feed.history = { coverage: 'local-history', usage: { measure: 'total-tokens', recent30d: { sessions: [], subscriptionProjects: [
    { subscriptionRef: ref, models: [{ model: recorded.model, tokens: 100, effort: 'medium', lastObservedAt: recorded.current.observedAt }] },
  ] } } };
  assert.ok(read().keys.includes('gpt-retired'));
});

test('D391 a model the ticked subscription only offers takes nothing from an All entry that includes the unticked one', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const display = engineProviders()['codex-comparison'].display;
  const id = display.details.effortComparisons.recent30d.find(scope => scope.scope !== 'all').models[0].model;
  const { feed, comparisons, own, ref } = await besideUnticked({ model: id, tokens: 1e12 }, false);
  for (const period of ['today', 'recent7d', 'recent30d'])
    for (const scope of comparisons[period]) if (scope.scope === ref) scope.models = scope.models.filter(entry => entry.model !== id);
  const instant = Date.parse('2026-11-04T12:00:00Z');
  const rows = quotaRows(feed, instant);
  const read = () => {
    const keys = modelKeys(feed, rows, '30d', instant, true, true, true);
    const usage = modelUsage(feed, rows, false, '30d', instant);
    return { ids: keys.map(key => key.model.id), key: keys.find(key => key.model.id === id),
      selected: selectedModelID('', keys, feed, rows, true, instant),
      lastUsedAt: usage.lastUsedAt.get(id), levels: [...usage.usedEfforts.get(id) ?? []] };
  };
  const offered = read();
  assert.equal(offered.key.unused, true);
  assert.equal(offered.key.current, null);
  assert.notEqual(offered.ids[0], id);
  assert.notEqual(offered.selected, id);
  assert.equal(offered.lastUsedAt, undefined);
  assert.deepEqual(offered.levels, []);

  const observedAt = '2026-11-04T11:00:00Z';
  comparisons.ladders.push({ model: id, current: 'low', efforts: ['low'], targets: [] });
  feed.details.publishedModels = feed.details.publishedModels.map(model => model.id !== id ? model :
    { ...model, efforts: [level('low', 10, 1), ...model.efforts.filter(entry => entry.effort !== 'low')] });
  own.models.push({ model: id, tokens: 1, current: { effort: 'low', observedAt } });
  const used = read();
  assert.ok(!used.key.unused);
  assert.equal(used.key.current, 'low');
  assert.equal(used.ids.indexOf(id), own.models.length - 1, 'its own token count orders it');
  assert.equal(used.lastUsedAt, Date.parse(observedAt));
  assert.deepEqual(used.levels, ['low']);
});

// A ticked subscription that offers 'own' and never ran it, beside the unticked tool. 'other' is its own older use.
function offeredFeed() {
  const { feed, rows } = admissionFeed();
  feed.details.publishedModels = ['own', 'other'].map(id => ({ id, name: id, developerId: 'openai', recommended: 'medium',
    efforts: [level('low', 10, 1), level('medium', 20, 2), level('high', 30, 3)] }));
  const window = { sessions: [], subscriptionProjects: [{ subscriptionRef: first, models: [
    { model: 'other', tokens: 10, effort: 'medium', lastObservedAt: '2026-11-04T08:00:00Z' }] }] };
  feed.history = { coverage: 'local-history', usage: { measure: 'total-tokens', recent30d: window } };
  const read = () => {
    const keys = modelKeys(feed, rows, '30d', now, true, true, true);
    const usage = modelUsage(feed, rows, false, '30d', now);
    return { key: keys.find(key => key.model.id === 'own'), selected: selectedModelID('', keys, feed, rows, true, now),
      lastUsedAt: usage.lastUsedAt.get('own'), levels: [...usage.usedEfforts.get('own') ?? []] };
  };
  return { feed, rows, window, read };
}

test('D391 an unbound total counts only when every source without a subscription in it is admitted', () => {
  const { window, read } = offeredFeed();
  const lastObservedAt = '2026-11-04T12:20:00Z';
  window.unboundModels = [{ model: 'own', tokens: 9000, effort: 'high', lastObservedAt }];
  window.bindings = [{ source: 'codex', subscriptionRef: null }, { source: 'zcode', subscriptionRef: null }];
  const closed = read();
  assert.equal(closed.key.unused, true);
  assert.equal(closed.key.current, null);
  assert.equal(closed.selected, 'other');
  assert.equal(closed.lastUsedAt, undefined);
  assert.deepEqual(closed.levels, []);

  window.bindings = [{ source: 'codex', subscriptionRef: null }];
  const open = read();
  assert.ok(!open.key.unused);
  assert.equal(open.selected, 'own');
  assert.equal(open.lastUsedAt, Date.parse(lastObservedAt));
  assert.deepEqual(open.levels, ['high']);
});

test('#3980 All counts admitted unbound use once and labels a recorded level separately from the recommendation', () => {
  const { feed, rows, window, read } = offeredFeed();
  const lastObservedAt = '2026-11-04T12:20:00Z';
  const a = { model: 'own', tokens: 60, effort: 'high', lastObservedAt };
  const b = { model: 'other', tokens: 100, lastObservedAt };
  window.subscriptionProjects[0].models = [a, b];
  window.unboundModels = [{ ...a, tokens: 90 }];
  window.bindings = [{ source: 'codex', subscriptionRef: null }];
  feed.details.publication = { publicationId: 'p', models: [] };
  const all = { scope: 'all', models: [{ model: 'own', tokens: 150 }, { ...b }] };
  feed.details.effortComparisons = { publicationId: 'p', ladders: [],
    fallbackLadders: [{ model: 'own', current: '', baseline: { effort: 'medium' },
      efforts: ['medium', 'high'], targets: [{ effort: 'medium', costRatio: 1 }] }],
    recent30d: [all, { scope: first, models: [{ model: 'own', tokens: 60 }, b] }] };
  const order = () => modelKeys(feed, rows, '30d', now, true, true, true).map(key => key.model.id);
  const { key, levels } = read();
  const marker = key => compare({ appearance: { locale: 'en' }, text: name => name }, key)
    .match(/data-now-left="\d+">([^<]*)/)?.[1];
  assert.deepEqual({ order: order(), levels, current: key.current, base: key.base,
    marker: marker(key) },
    { order: ['own', 'other'], levels: ['high'], current: null, base: 'medium', marker: 'Recommended ' });
  feed.details.sessions = [{ ...session('own', first, 'high', lastObservedAt), state: 'running' }];
  assert.equal(marker(read().key), 'Recommended ', 'a session alone cannot label the baseline current');
  const comparisons = feed.details.effortComparisons;
  comparisons.recent30d[1].models[0].current = { effort: 'high', observedAt: lastObservedAt };
  comparisons.ladders.push({ model: 'own', current: 'high', efforts: ['medium', 'high'],
    targets: [{ effort: 'high', costRatio: 1 }] });
  assert.equal(read().key.base, 'high');
  assert.equal(marker(read().key), 'now H');
  // Bracket the total on both sides to catch counting either share twice.
  for (const tokens of [149, 151]) {
    b.tokens = tokens;
    assert.equal(order()[0], tokens < 150 ? 'own' : 'other');
  }
  b.tokens = 100;
  window.bindings.push({ source: 'zcode', subscriptionRef: null });
  assert.deepEqual(order(), ['other', 'own'], 'a withheld total contributes nothing');
  window.bindings.pop();
  feed.projection.rows[1].surfaces = ['dock'];
  rows.push(row(second));
  assert.deepEqual(order(), ['own', 'other'], 'the engine All already includes the 90 tokens');
});

test('D391 off the Dock a key marks the newest level among its own entry and admitted sessions', () => {
  const { feed, read } = offeredFeed();
  const entry = { model: 'own', tokens: 100, current: { effort: 'low', observedAt: '2026-11-04T09:00:00Z' } };
  feed.details.publication = { publicationId: 'p', models: [] };
  feed.details.effortComparisons = { publicationId: 'p', fallbackLadders: [],
    ladders: [{ model: 'own', current: 'low', efforts: ['low'], targets: [] }],
    recent30d: [{ scope: 'all', models: [entry] }, { scope: first, models: [entry] }] };
  assert.equal(read().key.current, 'low');
  const running = (source, effort, lastObservedAt) => ({ ...session('own', null, effort, lastObservedAt), source,
    sessionRef: source, state: 'running' });
  feed.details.sessions = [running('codex', 'high', '2026-11-04T11:00:00Z'), running('zcode', 'medium', '2026-11-04T12:00:00Z')];
  assert.equal(read().key.current, 'high');
  // The newest run was at a level with no published entry, so no older level stands for it.
  const sessions = feed.details.sessions;
  feed.details.sessions = [...sessions, { ...running('codex', 'xhigh', '2026-11-04T11:30:00Z'), sessionRef: 'later' }];
  assert.equal(read().key.current, null);
  feed.details.sessions = sessions;
  const visible = feed.details.effortComparisons.recent30d.find(scope => scope.scope === first);
  visible.models = [{ ...entry, current: { effort: 'xhigh', observedAt: '2026-11-04T11:30:00Z' } }];
  assert.equal(read().key.current, null);
  for (const scope of feed.details.effortComparisons.recent30d) scope.models = [];
  assert.equal(read().key.current, 'high');
  feed.details.sessions = [feed.details.sessions[1]];
  assert.equal(read().key.current, null);
});

const level = (effort, ability, cost, more = {}) => ({ effort, label: effort, ability, cost, time: 30, star: effort === 'medium', ...more });
const key = (id, efforts, more = {}) => ({ model: { id, name: id, recommended: 'medium', efforts }, current: null, unused: false, ...more });
const keys = () => [key('Alpha', [level('medium', 20, 1)]), key('Beta', [level('medium', 30, 2)]),
  key('Gamma', [level('medium', 10, 0.5)], { unused: true })];

test('with nothing used the most recently used model is compared from, else the strongest', () => {
  const unused = keys().map(entry => ({ ...entry, unused: true }));
  assert.equal(comparisonOf(unused, undefined, false).base.modelId, 'Beta');
  assert.equal(comparisonOf(unused, undefined, false, { lastUsedAt: new Map([['Gamma', now], ['Alpha', now - 1]]) }).base.modelId, 'Gamma');
});

test('a model its subscription no longer offers is neither drawn nor an answer', () => {
  const [alpha, beta, gamma] = keys();
  const comparison = comparisonOf([alpha, { ...beta, chartExcluded: true }, gamma], 'Alpha', false);
  assert.deepEqual(comparison.points.map(point => point.modelId).sort(), ['Alpha', 'Gamma']);
  assert.equal(comparison.answers.cheapestStronger, null);
});

test('the verdict, its base and the table read in both languages; a qualified answer takes precedence over nearest', () => {
  for (const [locale, verdict, plate, nearest] of [['en', 'Stronger ones all cost more', 'vs Alpha', 'nearest'], ['zh-CN', '更强的都更贵', '比 Alpha', '最接近']]) {
    const models = keys();
    const lower = entryLower(models, models[0], false, {}, locale);
    assert.match(lower, new RegExp('data-verdict="stronger-cost-more">' + verdict));
    assert.match(lower, new RegExp('data-role="te-base">' + plate));
    assert.equal((lower.match(/data-role="te-answer"/g) ?? []).length, 2);
    assert.doesNotMatch(lower, new RegExp(nearest));
    assert.match(lower, /data-answer="cheapestStronger" data-model-id="Beta"/);
    assert.match(lower, /data-answer="strongestCheaper" data-model-id="Gamma"/);
    assert.doesNotMatch(lower, /价钱/);
  }
});

test('#4222: table and pair names open the corresponding model’s effort ladder', () => {
  for (const [locale, destination] of [['en', 'Effort ladder'], ['zh-CN', '档位对比图']]) {
    const models = keys();
    const targets = list => [...entryLower(list, list[0], false, {}, locale)
      .matchAll(/<button [^>]*data-glass-stop[^>]*data-act="chart-model:(\d+)"[^>]*aria-label="([^"]+)"/g)]
      .map(match => [Number(match[1]), match[2]]);
    assert.deepEqual(targets(models), [[1, 'Beta · ' + destination], [2, 'Gamma · ' + destination]]);
    assert.deepEqual(targets(models.slice(0, 2)), [[1, 'Beta · ' + destination], [0, 'Alpha · ' + destination]]);
  }
});

test('a provisional ability gets no verdict about other models and no answer', () => {
  for (const [locale, words] of [['en', 'Provisional ability · not compared'], ['zh-CN', '能力分暂定 · 不做比较']]) {
    const models = keys();
    models[0].model.efforts[0].provisional = true;
    const lower = entryLower(models, models[0], false, {}, locale);
    assert.ok(lower.includes(words));
    assert.doesNotMatch(lower, /data-verdict|te-answer/);
  }
});

test('an unused model is called unused only when history was read for the scope', () => {
  for (const [locale, unused] of [['en', 'Unused'], ['zh-CN', '没用过']]) {
    const models = keys();
    assert.ok(entryLower(models, models[0], false, { read: true }, locale).includes(' · ' + unused));
    assert.ok(!entryLower(models, models[0], false, { read: false }, locale).includes(unused));
  }
});

test('local history counts as read only with a binding for a subscription in scope', () => {
  const history = coverage => ({ history: { coverage, subscriptions: [{ subscriptionRef: first }] } });
  assert.equal(historyRead(history('local-history'), [row(first)]), true);
  assert.equal(historyRead(history('local-history'), [row(second)]), false);
  assert.equal(historyRead(history('unavailable'), [row(first)]), false);
  assert.equal(historyRead({}, [row(first)]), false);
});

test('a drawn extra model that would change the answer makes the verdict name the plans', () => {
  for (const [locale, plain, scoped] of [['en', 'Stronger ones all cost more', 'In your plans: stronger ones all cost more'],
    ['zh-CN', '更强的都更贵', '订阅内更强的都更贵']]) {
    const models = keys();
    const said = list => entryLower(list, list[0], true, {}, locale).match(/data-verdict="[^"]*">([^<]*)</)[1];
    const extra = (ability, cost) => key('Delta', [level('medium', ability, cost)], { unused: true, extra: true });
    assert.equal(said(models), plain);
    assert.equal(said([...models, extra(40, 3)]), plain);
    assert.equal(said([...models, extra(40, 1)]), scoped);
  }
  for (const [locale, scoped] of [['en', 'In your plans: nothing stronger'], ['zh-CN', '订阅内没有更强的']]) {
    // One offered model and one extra: two points, yet no pair to draw, the extra is in no answer.
    const models = [key('Alpha', [level('medium', 20, 1)]), key('Delta', [level('medium', 40, 3)], { unused: true, extra: true })];
    const lower = entryLower(models, models[0], true, {}, locale);
    assert.ok(lower.includes('>' + scoped + '<'), lower);
    assert.doesNotMatch(lower, /te-answer/);
  }
});

test('a stronger provisional model is said not to be compared', () => {
  for (const [locale, words] of [['en', '(provisional not compared)'], ['zh-CN', '（暂定的未比较）']]) {
    const models = keys();
    const said = () => entryLower(models, models[0], false, {}, locale).includes(`<span data-role="te-verdict-note">${words}</span>`);
    assert.equal(said(), false);
    models[1].model.efforts[0].provisional = true;
    assert.equal(said(), true);
    models[1].model.efforts[0].ability = 15;
    assert.equal(said(), false);
  }
});

test('a used model with no score to place it by is counted apart', () => {
  const unscored = key('Delta', []), noCost = key('Echo', [level('medium', 20, null)]);
  assert.equal(unscoredCount([...keys(), unscored, noCost]), 2);
  // An unused one is not counted at all, and neither is one its subscription no longer offers.
  assert.equal(unscoredCount([...keys(), { ...unscored, unused: true }, { ...noCost, chartExcluded: true }]), 0);
});

test('without a published time there is no fastest column', () => {
  const models = keys().map(entry => ({ ...entry, model: { ...entry.model, efforts: entry.model.efforts.map(e => ({ ...e, time: null })) } }));
  const lower = entryLower(models, models[0], false, {}, 'en');
  assert.match(lower, /data-columns="2"/);
  assert.doesNotMatch(lower, /Fastest/);
});

test('a lit model with no published score leaves the lower area to the page', () => {
  const models = keys();
  models[0].model.efforts[0].ability = null;
  assert.equal(entryLower(models, models[0], false, {}, 'en'), undefined);
});

test('#2887: a knob action asked without a pressed control means the button, not the level on the chart', () => {
  globalThis.CSS ??= { escape: value => value };
  const level = { name: 'the level on the chart' }, detent = { name: 'the detent key' };
  // A tour lets the knob's keys through and nothing on the screen.
  const during = querySelector => ({ active: true, alerts: false, glance: false, tour: { allows: target => target === detent },
    root: { hasAttribute: name => name === 'data-tour-step', querySelector } });
  const both = selector => selector.startsWith('button') ? detent : level;
  assert.equal(allowsAction(during(both), 'effort:low'), true);
  // What has no button, as a model's point, is still found.
  const onlyMark = selector => selector.startsWith('button') ? null : detent;
  assert.equal(allowsAction(during(onlyMark), 'chart-model:1'), true);
});

// The formal review of #2855: a capped ranking lists fewer models than the subscription offers.
const offeredModel = (id, ability, cost) => ({ id, name: id, developerId: 'openai', recommended: 'medium',
  efforts: [level('medium', ability, cost)] });
const offered = [offeredModel('Used', 20, 2), offeredModel('Better', 40, 1), offeredModel('Cheaper', 10, 0.5)];
const cappedFeed = ({ otherModels = 0, truncated = false, dropped = false }) => ({
  subscriptions: [{ subscriptionRef: first }], projection: { rows: [] },
  details: { publication: { publicationId: 'p', models: offered }, publishedModels: [],
    subscriptions: [{ subscriptionRef: first, reportedModels: offered.map(model => model.id) }],
    recentSessions: [{ ...session('Used', first, 'medium', '2026-11-04T12:00:00Z'), source: 'codex', sessionRef: 'a',
      totalTokens: 10 }],
    effortComparisons: { publicationId: 'p', ladders: [], fallbackLadders: [], truncated, today: [], recent7d: [],
      recent30d: dropped ? [] : [{ scope: 'all', models: [{ model: 'Used', tokens: 10 }], otherModels }] } },
});
const cappedRows = [{ id: first, row: { id: 'codex' }, account: { subscriptionRef: first, plan: { id: 'plus' } } }];
const compared = cap => {
  const keys = modelKeys(cappedFeed(cap), cappedRows, '30d', now, true, true, true, false, true);
  const comparison = comparisonOf(keys, 'Used', false);
  return { listed: keys.filter(entry => !entry.unused).map(entry => entry.model.id), verdict: comparison.verdict,
    stronger: comparison.answers.cheapestStronger?.point.modelId,
    lower: entryLower(keys, keys.find(entry => entry.model.id === 'Used'), false, {}, 'en') };
};
// The ranking is capped, its scope is kept but another was dropped, or its own scope was dropped.
for (const [input, cap] of [['otherModels', { otherModels: 1 }], ['truncated', { truncated: true }],
  ['truncated with the scope dropped', { truncated: true, dropped: true }]]) {
  test(`a ranking with ${input} compares every offered model, lists no more of them and calls none unused`, () => {
    const complete = compared({});
    assert.equal(complete.stronger, 'Better');
    assert.match(complete.lower, /Unused/);
    const capped = compared(cap);
    // The roster nobody compares from ends with the ranking, as before.
    assert.deepEqual(modelKeys(cappedFeed(cap), cappedRows, '30d', now, true, true, true).map(entry => entry.model.id), ['Used']);
    assert.deepEqual([capped.listed, capped.verdict, capped.stronger], [['Used'], complete.verdict, 'Better']);
    assert.match(capped.lower, /data-model-id="Better"/);
    assert.doesNotMatch(capped.lower, /Unused/);
  });
}

// #3217: All, with Codex history read and one Codex model used, and Claude Code waiting for permission.
const mixed = () => {
  const made = (id, developerId, ability, cost) => ({ ...offeredModel(id, ability, cost), developerId });
  const published = [made('CodexUsed', 'openai', 20, 2), made('ClaudeBetter', 'anthropic', 40, 1),
    made('ClaudeCheaper', 'anthropic', 10, 0.5)];
  const refs = [['codex', first, ['CodexUsed']], ['claude-code', second, ['ClaudeBetter', 'ClaudeCheaper']]];
  const data = {
    subscriptions: refs.map(([, ref]) => ({ subscriptionRef: ref })), projection: { rows: [] },
    history: { coverage: 'local-history', subscriptions: [{ subscriptionRef: first }],
      providerHistory: [{ tool: 'claude-code', availability: 'consent_required' }] },
    details: { publication: { publicationId: 'p', models: published }, publishedModels: [],
      subscriptions: refs.map(([, ref, reportedModels]) => ({ subscriptionRef: ref, reportedModels })),
      recentSessions: [{ ...session('CodexUsed', first, 'medium', '2026-11-04T12:00:00Z'), source: 'codex', sessionRef: 'a',
        totalTokens: 10 }] },
  };
  const rows = refs.map(([id, ref]) => ({ id: ref, row: { id, name: { en: id, zh: id } },
    account: { subscriptionRef: ref, plan: { id: 'plus' } } }));
  return { data, rows };
};
const rendered = (comparing, { from = mixed(), locale = 'en', lit, showAll = false, threeD = false } = {}) => {
  // Names are measured on a canvas; without one the chart estimates their width.
  globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
  const { data, rows } = from;
  const chartModels = modelKeys(data, rows, '30d', now, true, true, true, false, true);
  const c = { preview: null, holdingDial: false, draggingDial: false, tapeHome: null, range: '30d', showAllModels: showAll,
    detected: [], modelComparison: comparing, chartModels, models: chartModels.filter(entry => !entry.unused),
    appearance: { locale }, text: id => id };
  const modelsPage = createModelsPage();
  if (threeD) modelsPage.onReselect();
  const page = modelsPage.render(c, { model: { data }, rows, selected: undefined, models: c.models, chartModels,
    modelKey: chartModels.find(entry => entry.model.id === lit) ?? c.models[0], preview: null, appearance: c.appearance, now, form: 'deck', range: '30d' });
  return { ...page, header: page.header('') };
};

function pendingPublication() {
  const from = mixed();
  const { publication, subscriptions, recentSessions } = from.data.details;
  const pending = { id: 'old', name: 'Astra 6.2', developerId: 'openai', lineageId: 'astra',
    lineageStatus: 'older', evaluation: 'pending', recommended: '', efforts: [] };
  Object.assign(publication.models[0], { lineageId: 'astra', lineageStatus: 'current', name: 'Astra 6.3' });
  publication.models.push(pending, { ...pending, id: 'other', name: 'Sol 6.1', lineageId: 'sol' });
  subscriptions[0].reportedModels.push('old', 'other');
  for (const model of ['old', 'other']) recentSessions.push({ ...recentSessions[0], model, sessionRef: model });
  return from;
}

test('#4062 both chart views name used models without a point and link only the published successor', () => {
  for (const [locale, message] of [['en', 'No current score. Its usage still counts.'], ['zh-CN', '暂无当前评分，用量照常统计。']]) {
    for (const threeD of [false, true]) {
      const from = pendingPublication();
      const { header, lower, top } = rendered('', { from, locale, threeD, lit: 'old' });
      assert.doesNotMatch(header, /Astra 6\.2|Sol 6\.1/);
      assert.match(top, /Astra 6\.2/);
      assert.match(top, /Sol 6\.1/);
      assert.match(header, locale === 'en' ? /3 used, 2 without a score/ : /用过 3 个，2 个没有评分/);
      assert.ok(lower.includes(message), lower);
      assert.ok(lower.includes(locale === 'en' ? 'Newer model' : '较新模型'));
      const link = lower.match(/data-act="(chart-model:\d+)"[^>]*>Astra 6\.3/);
      assert.ok(link);
      const chartModels = modelKeys(from.data, from.rows, '30d', now, true, true, true, false, true);
      const glass = { cloneNode: () => ({}) };
      const c = { active: true, root: { hasAttribute: () => false }, screenPage: 3, rows: from.rows,
        pages: { models: { wireframe: threeD } }, chartModels, modelID: 'old', top: glass, lower: glass, refresh() {} };
      act(c, link[1]);
      assert.equal(c.pickedModelID, 'CodexUsed');
      assert.equal(c.modelID, 'CodexUsed');
      assert.doesNotMatch(lower, /comparison-value|te-answer|te-verdict|★/);
      assert.doesNotMatch(top, /data-model-id="(old|other)"/);
      assert.doesNotMatch(rendered('', { from, locale, threeD, lit: 'other' }).lower, /Astra 6\.3/);
    }
  }
});

test('#4062 the count distinguishes a missing score from a missing cost in both languages', () => {
  for (const [locale, none, some, all] of [
    ['en', '3 used', '3 used, 2 without a score', '3 used, without a score'],
    ['zh-CN', '用过 3 个', '用过 3 个，2 个没有评分', '用过 3 个，没有评分'],
  ]) {
    const from = pendingPublication();
    const models = from.data.details.publication.models;
    const used = models.filter(model => ['old', 'other', 'CodexUsed'].includes(model.id));
    const count = () => rendered('', { from, locale, lit: 'old' }).header.match(/data-role="te-model-count">([^<]+)/)?.[1];
    assert.equal(count(), some);
    for (const model of used) model.efforts = [];
    assert.equal(count(), all);
    for (const model of used) model.efforts = [level('medium', 33, null)];
    assert.equal(count(), none);
  }
});

// The record sits on each published model object the page may read.
function scoreModels(from, scores) {
  const { publication, publishedModels = [] } = from.data.details;
  for (const model of [...publishedModels, ...publication.models]) {
    if (scores[model.id]) model.earlierScore = scores[model.id];
  }
  return from;
}

test('#4062 an earlier score is named and dated beside its level, and without a level when none is known', () => {
  // Without a level the last sentence cannot speak of the "other" levels: none is shown.
  for (const [effort, figures, limitsSaid] of [
    ['high', { en: 'H · Ability 41 · Cost — · Speed —', 'zh-CN': 'H · 能力 41 · 成本 — · 速度 —' },
      { en: 'Cost, speed, other levels and the former recommendation were not published.',
        'zh-CN': '未公布成本、速度、其他档位和当时的推荐档。' }],
    [null, { en: 'Ability 41 · Cost — · Speed —', 'zh-CN': '能力 41 · 成本 — · 速度 —' },
      { en: 'Cost, speed, effort level and the former recommendation were not published.',
        'zh-CN': '未公布成本、速度、档位和当时的推荐档。' }],
  ]) {
    const score = { version: 'v1', asOf: '2026-10-01', ability: 41, effort };
    const from = scoreModels(pendingPublication(), { old: score, CodexUsed: score });
    for (const threeD of [false, true]) {
      for (const [locale, name, dated] of [
        ['en', 'Astra 6.2 · earlier score', 'Earlier benchmark, 2026-10-01; not comparable with new scores'],
        ['zh-CN', 'Astra 6.2 · 旧版分数', '旧版评测，2026-10-01，不能和新分数直接比'],
      ]) {
        const { top, lower } = rendered('', { from, locale, threeD, lit: 'old' });
        assert.match(top, /<circle [^>]*r="4\.5" fill="none" stroke="currentColor" stroke-width="1\.5" stroke-dasharray="2\.4 2\.31"/);
        assert.ok(top.includes(name), top);
        assert.ok(lower.includes(dated), lower);
        assert.ok(lower.includes('<p>' + figures[locale] + '</p>'), lower);
        assert.ok(lower.includes('<p class="te-muted">' + limitsSaid[locale] + '</p>'), lower);
        assert.doesNotMatch(lower, /te-verdict|te-answer|comparison-value|★/);
      }
      // A current score comes first.
      assert.doesNotMatch(rendered('', { from, threeD, lit: 'CodexUsed' }).lower, /Earlier benchmark/);
    }
  }
});

// The record claims far more than any current score, on pending and on scored models, so a reader of it would show.
const withEarlierScores = from => scoreModels(from, Object.fromEntries(['old', 'other', 'CodexUsed'].map((id, index) =>
  [id, { version: 'v1', asOf: '2026-10-01', ability: 999, effort: index ? null : 'max' }])));
const withAndWithout = read => [read(pendingPublication()), read(withEarlierScores(pendingPublication()))];
const chartKeys = ({ data, rows }) => modelKeys(data, rows, '30d', now, true, true, true, false, true);
const drawn = from => projectModelChart(from.data, from.rows, false, '30d', now, chartKeys(from), new Set());

test('#4062 an earlier score ranks nothing', () => {
  const [without, having] = withAndWithout(from => chartKeys(from).map(key => key.model.id));
  assert.ok(without.includes('old'));
  assert.deepEqual(having, without);
});

test('#4062 an earlier score stars nothing', () => {
  const [without, having] = withAndWithout(from => drawn(from).keys.map(key => ({ id: key.model.id,
    current: key.observedEffort, recommended: key.recommendedEffort, chart: key.chartEffort, provisional: key.provisional,
    status: key.publicationStatus, efforts: key.model.efforts })));
  assert.deepEqual(having, without);
  const pending = having.find(key => key.id === 'old');
  assert.deepEqual([pending.recommended, pending.chart, pending.status, pending.efforts], [null, null, 'unscored', []]);
});

test('#4062 an earlier score chooses no default model', () => {
  const [without, having] = withAndWithout(from => [true, false].map(entering => projectModels(from.data, {
    rows: from.rows, range: '30d', now, all: true, currentDay: true, onModels: true, showAll: false, entering,
    previousUnused: false, modelID: '', pickedModelID: '' }).modelID));
  assert.ok(without.every(Boolean));
  assert.deepEqual(having, without);
});

test('#4062 an earlier score is compared with nothing', () => {
  const [without, having] = withAndWithout(from => {
    const { keys, facts } = drawn(from);
    return { current: comparisonOf(keys, 'CodexUsed', true, facts), pending: comparisonOf(keys, 'old', true, facts),
      lower: rendered('', { from, lit: 'CodexUsed', showAll: true }).lower };
  });
  assert.equal(without.current.base.modelId, 'CodexUsed');
  assert.deepEqual(having, without);
  const { keys, facts } = drawn(withEarlierScores(pendingPublication()));
  assert.equal(entryLower(keys, keys.find(key => key.model.id === 'old'), true, facts, 'en'), undefined);
});

test('#4062 an earlier score advises nothing', async () => {
  globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
  const { cautionItems } = await import(src + 'caution.js');
  const [without, having] = withAndWithout(() => null).map((_, index) => {
    const data = capture();
    const tool = data.projection.rows[0], account = tool.accounts[0];
    account.subscriptionRef = first;
    data.subscriptions = [{ subscriptionRef: first, accounts: [{ tool: tool.id, account: structuredClone(account) }] }];
    const later = new Date(Date.parse(account.observedAt) + 3600000).toISOString();
    for (const window of account.windows) {
      Object.assign(window, { current: true, remainingPercent: 3, validUntil: later, displayUntil: later, resetsAt: later });
    }
    const running = (model, sessionRef) => ({ model, sessionRef, subscriptionRef: first, state: 'running', effort: 'max',
      source: 'codex', lastObservedAt: account.observedAt });
    data.details.sessions = [running('old', 'a'), running('CodexUsed', 'b')];
    data.details.publication = pendingPublication().data.details.publication;
    data.details.publication.models.find(model => model.id === 'CodexUsed').efforts.push(level('max', 25, 8));
    if (index) withEarlierScores({ data });
    return cautionItems(data, Date.parse(account.observedAt), 25).filter(item => item.topic === 'advice');
  });
  // The control: the scored model is advised, the pending one is not.
  assert.equal(without.length, 1);
  assert.deepEqual(having, without);
});

test('#3217: with quota only, a second press on Models still draws a chart', () => {
  const from = mixed();
  delete from.data.history;
  delete from.data.details.recentSessions;
  assert.match(rendered('', { from }).top, /<svg.*data-view="ladder"/);
  const second = rendered('', { from, threeD: true });
  assert.match(second.top, /<svg.*data-view="wireframe"/);
  assert.match(second.top, /data-role="te-model-point"/);
});

test('#3217: a lit model of an unread tool opens 3D when the used models have no tiers', () => {
  const from = mixed();
  from.data.details.publication.models.find(model => model.id === 'CodexUsed').efforts = [];
  assert.match(rendered('', { from, lit: 'ClaudeBetter' }).top, /<svg.*data-view="ladder"/);
  assert.match(rendered('', { from, lit: 'ClaudeBetter', threeD: true }).top, /<svg.*data-view="wireframe"/);
});

// What the Mac capture waits for before its outside-tier pictures, on its own fixtures. Model 1 is lit there, so no
// the lit point carries its cost and opens that model’s levels.
test('#3217: at the capture\'s outside-tier entry the lit point and Model 3 read the same High cost', () => {
  const harness = readFileSync(new URL('../../../native/tools/ci/design-capture-pilot/DesignCapture2487.swift', import.meta.url), 'utf8');
  const reviewScene = Function(harness.split('private static let reviewScenes = """')[1].split('"""')[0] + '\nreturn reviewScene')();
  for (const scene of ['extreme', 'none']) for (const [locale, vs] of [['en', 'vs '], ['zh-CN', '比 ']]) {
    const data = reviewScene(teEdgeFixture, scene, new Date(now).toISOString());
    const rows = data.projection.rows.map(tool => ({ id: tool.accounts[0].subscriptionRef, row: tool, account: tool.accounts[0] }));
    const { top, lower } = rendered('', { from: { data, rows }, locale, lit: 'comparison-0' });
    assert.equal(lower.match(/data-role="te-base"[^>]*>(.*?)<\/[a-z]+><[a-z]+[^>]*data-role="te-verdict"/s)[1].replace(/<[^>]*>/g, ''), vs + 'Model 1 ★H');
    assert.doesNotMatch(top, /data-role="te-preview-point"/);
    for (const point of [/<g[^>]*data-role="te-lit-model"[^>]*>/, /<g[^>]*data-model-id="comparison-2"[^>]*>/]) {
      const tag = top.match(point)[0];
      assert.ok(tag.includes('data-cost="3"') && tag.includes('×1.0'), tag);
    }
    assert.match(top, /data-role="te-lit-model" data-model-id="comparison-0" data-act="chart-model:0"/);
  }
});

test('#4059 All includes an unread subscription even when its only model loses every comparison', () => {
  const from = mixed();
  const { details } = from.data;
  details.subscriptions[0].reportedModels.push('ClaudeBetter', 'ClaudeCheaper');
  details.subscriptions[1].reportedModels = ['Other'];
  details.publication.models.push(offeredModel('Other', 5, 20));
  const flat = rendered('', { from });
  assert.equal(marks(flat.top).Other, 'unknown-model');
  assert.doesNotMatch(flat.top, /Other · Unused/);
  const solid = rendered('', { from, threeD: true });
  assert.match(solid.top, /data-model-id="Other"/);
});

test('#4059 3D draws the flat catalogue without a lit key and keeps the history notice', () => {
  const from = mixed();
  delete from.data.history;
  from.data.details.recentSessions = [];
  const flat = rendered('', { from });
  const solid = rendered('', { from, threeD: true });
  assert.match(solid.top, /data-view="wireframe"/);
  assert.match(solid.header, /no local history/);
  assert.deepEqual([...solid.top.matchAll(/data-model-id="([^"]+)"/g)].map(m => m[1]).sort(), Object.keys(marks(flat.top)).sort());
  assert.doesNotMatch(solid.top, /Unused/);
});

test('#4059 3D shows the published levels when history was read and nothing ran', () => {
  const from = mixed();
  from.data.details.recentSessions = [];
  from.data.history.subscriptions.push({ subscriptionRef: second });
  from.data.history.providerHistory = [];
  const flat = rendered('', { from });
  const solid = rendered('', { from, threeD: true });
  assert.match(solid.top, /data-view="wireframe"/);
  assert.deepEqual([...solid.top.matchAll(/data-model-id="([^"]+)"/g)].map(m => m[1]).sort(), Object.keys(marks(flat.top)).sort());
  assert.match(solid.top, /Ability ↑ 40 · Cost → ×2\.0 · Speed ↗ 2\.0 tasks\/min/);
});

test('#3217: the header says nothing is unused when the only other models are of a tool whose history is not read', () => {
  assert.doesNotMatch(rendered('').header, /not used/);
});

test('#3217: no point tooltip of a tool whose history is not read says Unused', () => {
  const { top } = rendered('');
  assert.match(top, /<title>ClaudeBetter /);
  assert.doesNotMatch(top, /Unused/);
});

test('#3217: no row label of a tool whose history is not read says Unused', () => {
  const { lower } = rendered('');
  assert.match(lower, /data-model-id="ClaudeBetter"/);
  assert.doesNotMatch(lower, /Unused/);
});

test('#3217: the hover comparison does not say a model of a tool whose history is not read was not used', () => {
  const { lower } = rendered('ClaudeBetter');
  assert.match(lower, /te-model-comparison/);
  assert.doesNotMatch(lower, /not used/);
});

test('#3217: a read tool keeps its unused models, and one an unread tool offers too is unknown', () => {
  const { data, rows } = mixed();
  const [own, shared] = [offeredModel('CodexIdle', 30, 2), offeredModel('Shared', 35, 2)];
  data.details.publication.models.push(own, shared);
  data.details.subscriptions[0].reportedModels.push('CodexIdle', 'Shared');
  data.details.subscriptions[1].reportedModels.push('Shared');
  const marked = unreadUnknown(modelKeys(data, rows, '30d', now, true, true, true, false, true), data, rows, new Set());
  const unknown = Object.fromEntries(marked.filter(entry => entry.unused).map(entry => [entry.model.id, !!entry.useUnknown]));
  assert.deepEqual(unknown, { CodexIdle: false, Shared: true, ClaudeBetter: true, ClaudeCheaper: true });
});

/** The classes of each model's points on the chart, by model. */
const marks = top => Object.fromEntries([...top.matchAll(/<title>([^<]*?) · [^<]*<\/title><circle class="([^"]*)"/g)]
  .map(match => [match[1], match[2]]));
const withIdle = () => {
  const from = mixed();
  from.data.details.publication.models.push(offeredModel('CodexIdle', 30, 1.5));
  from.data.details.subscriptions[0].reportedModels.push('CodexIdle');
  return from;
};

test('#3665: All checks history separately for two accounts of one tool', () => {
  const from = withIdle();
  const { data, rows } = from;
  rows[1].row = rows[0].row;
  data.history.providerHistory = [];
  data.details.publication.models = [offeredModel('CodexUsed', 20, 2), offeredModel('CodexIdle', 30, 1.5),
    offeredModel('CodexOther', 40, 1)];
  data.details.subscriptions[1].reportedModels = ['CodexOther'];

  const { top } = rendered('', { from, showAll: true });
  assert.equal(marks(top).CodexOther, 'unknown-model');
  assert.doesNotMatch(top, /<title>CodexOther [^<]*Unused/);
  assert.equal(marks(top).CodexIdle, 'unused-model');
  assert.match(top, /<title>CodexIdle [^<]*Unused/);
});

test('#3665: All draws the unread account’s dominated model as unknown with Show all models off', () => {
  const from = mixed();
  const { data, rows } = from;
  rows[1].row = rows[0].row;
  data.history.providerHistory = [{ tool: 'codex', availability: 'ok' }];
  const used = [1, 2, 3, 4].map(index => offeredModel('Used' + index, 20 + index, index));
  const other = offeredModel('CodexOther', 10, 5);
  other.efforts[0].time = 60;
  data.details.publication.models = [...used, other];
  data.details.subscriptions[0].reportedModels = used.map(model => model.id);
  data.details.subscriptions[1].reportedModels = [other.id];
  data.details.recentSessions = used.map((model, index) => ({
    ...session(model.id, first, 'medium', '2026-11-04T12:00:00Z'), sessionRef: String(index), totalTokens: 10,
  }));

  const { top } = rendered('', { from, showAll: false });
  assert.deepEqual(marks(top), {
    Used1: 'used-model lit-model', Used2: 'used-model', Used3: 'used-model', Used4: 'used-model',
    CodexOther: 'unknown-model',
  });
  const point = top.match(/data-model-id="CodexOther"[^>]*aria-label="([^"]+)"[^>]*><g><title>([^<]+)<\/title>/);
  assert.ok(point);
  for (const text of point.slice(1)) {
    assert.match(text, /CodexOther/);
    assert.doesNotMatch(text, /Unused/);
  }
});

test('#3217: a point of unknown use has its own mark, lit or not, and only a model known unused has the ring', () => {
  const resting = marks(rendered('', { from: withIdle(), showAll: true }).top);
  assert.equal(resting.CodexIdle, 'unused-model');
  assert.equal(resting.ClaudeBetter, 'unknown-model');
  const { top, header } = rendered('', { from: withIdle(), lit: 'ClaudeBetter' });
  assert.equal(marks(top).ClaudeBetter, 'unknown-model lit-model');
  assert.match(header, /○ not used/);
});

test('#3217: the counter says "used" when a point of unknown use is drawn beside the used ones', () => {
  const nine = () => {
    const from = mixed();
    const names = Array.from({ length: 9 }, (_, index) => 'Codex' + index);
    from.data.details.publication.models = [...names.map((name, index) => offeredModel(name, 20 + index, 2 + index)),
      ...from.data.details.publication.models.filter(model => model.id === 'ClaudeBetter')];
    from.data.details.subscriptions[0].reportedModels = names;
    from.data.details.subscriptions[1].reportedModels = ['ClaudeBetter'];
    from.data.details.recentSessions = names.map((name, index) => ({
      ...session(name, first, 'medium', '2026-11-04T12:00:00Z'), source: 'codex', sessionRef: 'a' + index, totalTokens: 10 }));
    return from;
  };
  for (const [locale, words] of [['en', '9 used'], ['zh-CN', '用过 9 个']]) {
    const { top, header } = rendered('', { from: nine(), locale });
    assert.equal(marks(top).ClaudeBetter, 'unknown-model');
    assert.match(header, new RegExp('data-role="te-model-count">' + words + '<'));
  }
});

test('#3217: the release note names the knob hint and the level keys, and no flat comparison', () => {
  const root = new URL('../../../../', import.meta.url);
  const fragment = new URL('changelog.d/te-models-all-scope-one-read-3217.md', root);
  const note = readFileSync(existsSync(fragment) ? fragment : new URL('CHANGELOG.md', root), 'utf8');
  assert.match(note, /the knob hint stays inside the screen when the entry hint is hidden, and Tab, Enter and Space work on the chart’s level buttons\./);
  // With quota only, a second press on Models opens 3D (#4059), so the note must not say the flat chart stays.
  assert.doesNotMatch(note, /keeps the comparison chart and verdict/);
});


test('#4222: without a lit key the standalone 3D instruction retires independently', () => {
  for (const locale of ['en', 'zh-CN']) for (const pair of [false, true]) {
    const chart = { chartOnly: true, threeD: true };
    const full = modelTeaching({ threeD: true }, locale, pair);
    const standalone = modelTeaching(chart, locale, pair);
    assert.deepEqual(standalone, [full[0].split(' · ')[1]]);
    assert.deepEqual(modelTeaching({ ...chart, knobLearned: true }, locale, pair), standalone);
    assert.deepEqual(modelTeaching({ ...chart, threeDLearned: true }, locale, pair), []);
    assert.deepEqual(modelTeaching({ threeD: true, knobLearned: true, threeDLearned: true }, locale, pair), []);
  }
});
