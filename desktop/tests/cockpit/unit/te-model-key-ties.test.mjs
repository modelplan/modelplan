// The page's fallback ranking (no engine comparisons): most used first; on equal use the key showing ★ first, then
// subscription order. A fallback key has no current effort, so none shows ★ and subscription order decides.
import assert from 'node:assert/strict';
import test from 'node:test';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';

const { modelKeys, quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');

const now = Date.parse('2026-12-13T12:00:00Z');
const at = '2026-12-13T10:00:00Z';
const model = (id, recommended) => ({ id, name: id, recommended, efforts: [{ effort: 'low' }, { effort: 'high' }] });
const rows = ['sub1', 'sub2'].map(id => ({ id, account: { subscriptionRef: id } }));

// The scopes arrive with the later subscription first, so the incoming order alone would list B before A.
const data = (tokensA, tokensB) => ({
  projection: { rows: [] },
  subscriptions: rows.map(row => ({ subscriptionRef: row.id })),
  details: { publishedModels: [model('A', 'high'), model('B', 'low')], recentSessions: [], sessions: [] },
  history: { coverage: 'local-history', usage: { measure: 'total-tokens', today: { sessions: [], subscriptionProjects: [
    { subscriptionRef: 'sub2', models: [{ model: 'B', tokens: tokensB, effort: 'low', lastObservedAt: at }] },
    { subscriptionRef: 'sub1', models: [{ model: 'A', tokens: tokensA, effort: 'low', lastObservedAt: at }] },
  ] } } },
});
const keys = value => modelKeys(value, rows, 'today', now, true);

test('#2031 equal use lists the fallback model keys in subscription order, none of them at a ★ level', () => {
  const listed = keys(data(100, 100));
  assert.deepEqual(listed.map(key => key.model.id), ['A', 'B']);
  assert.deepEqual(listed.map(key => key.current), [null, null]);
});

test('#2031 more use still leads subscription order', () => {
  assert.deepEqual(keys(data(100, 101)).map(key => key.model.id), ['B', 'A']);
});

// With engine comparisons. The engine breaks ties by its default subscription order; the page shows the saved one,
// which arrives here as the order of the rows.
// A fifth value marks a live session without recorded usage. As the engine sends it, a scope lists a model there
// only when that scope has no measured use of it.
const compared = (entries, live = false) => {
  const scoped = entries.map(([id, tokens, current, subscription, liveOnly = live]) => ({ entry: { model: id, tokens,
    ...(current ? { current: { effort: current } } : {}) }, subscription, liveOnly }));
  const list = values => {
    const models = values.filter(value => !value.liveOnly).map(value => value.entry);
    const measured = new Set(models.map(entry => entry.model));
    return { models, liveModels: values.filter(value => value.liveOnly && !measured.has(value.entry.model))
      .map(value => value.entry) };
  };
  return {
    projection: { rows: [] },
    subscriptions: rows.map(row => ({ subscriptionRef: row.id })),
    details: {
      publication: { publicationId: 'p', models: [] },
      publishedModels: [model('A', 'high'), model('B', 'low'), model('C', 'high')],
      effortComparisons: { publicationId: 'p', fallbackLadders: [],
        ladders: entries.filter(([, , current]) => current).map(([id, , current]) =>
          ({ model: id, current, efforts: ['low', 'high'], targets: [] })),
        today: [{ scope: 'all', ...list(scoped) },
          ...rows.map(row => ({ scope: row.id, ...list(scoped.filter(value => value.subscription === row.id)) }))] },
    },
  };
};
const ids = value => keys(value).map(key => key.model.id);

test('#3815 after High earlier in the week, only Today shows the switch to Medium', () => {
  const subscriptionRef = 'sub1';
  const row = { id: subscriptionRef, account: { subscriptionRef }, row: { id: 'codex' } };
  const session = { source: 'codex', subscriptionRef, model: 'A' };
  const earlier = { ...session, effort: 'high', lastObservedAt: '2026-12-09T10:00:00Z', totalTokens: 900 };
  const today = { ...session, effort: 'medium', lastObservedAt: at, totalTokens: 100 };
  const measured = tokens => ({ state: 'measured', tokens, unit: 'total' });
  const feed = {
    projection: { rows: [] }, subscriptions: [{ subscriptionRef }],
    details: { publication: { publicationId: 'p', models: [] },
      publishedModels: [{ ...model('A', 'medium'), efforts: [{ effort: 'medium' }, { effort: 'high' }] }] },
    history: { coverage: 'local-history', daily: [], hourly: [], subscriptions: [{ subscriptionRef, sources: [],
      usage: { today: measured(100), recent7d: measured(1000) } }] },
  };
  const daily = withEffortComparisons(feed, [today]).details.effortComparisons.today;
  const weekly = withEffortComparisons(feed, [earlier, today]).details.effortComparisons;
  weekly.today = daily;
  const home = renderHomeUsage({ appearance: { locale: 'en' }, range: '7d', rows: [row], models: [],
    model: { data: feed }, text: key => key }, true, now);
  const [day, week] = home.detailRows(row);
  assert.match(day, /Top model A <i>★<\/i>M<\/small>/);
  assert.match(week, /aria-label="Top model A">Top model A<\/small>/);
});

test('#2031 equal use follows the subscription order on screen', () => {
  assert.deepEqual(ids(compared([['B', 100, 'high', 'sub2'], ['A', 100, 'low', 'sub1']])), ['A', 'B']);
});

test('#2031 equal use lists the ★ level before an earlier subscription', () => {
  assert.deepEqual(ids(compared([['A', 100, 'low', 'sub1'], ['B', 100, 'low', 'sub2']])), ['B', 'A']);
});

test('#2031 more use still leads in the engine ranking', () => {
  assert.deepEqual(ids(compared([['B', 101, 'high', 'sub2'], ['A', 100, 'high', 'sub1']])), ['B', 'A']);
});

test('#2031 equal use of no subscription scope keeps the engine order, after the subscriptions', () => {
  assert.deepEqual(ids(compared([['C', 100, 'low'], ['B', 100, 'high'], ['A', 100, 'low', 'sub2']])), ['A', 'C', 'B']);
});

test('#2031 live-only models follow the same tie order', () => {
  assert.deepEqual(ids(compared([['B', 0, 'high', 'sub2'], ['A', 0, 'low', 'sub1']], true)), ['A', 'B']);
});

test('#2628 a live session without usage does not move a measured model ahead on equal use', () => {
  // sub1 has a live session on B; only sub2 measured B.
  assert.deepEqual(ids(compared([['B', 100, null, 'sub2'], ['A', 100, null, 'sub1'], ['B', 0, null, 'sub1', true]])),
    ['A', 'B']);
});

// A capped or dropped scope no longer says which subscription used a model; the engine ranked with all of it.
for (const [name, cut] of [
  ['a capped subscription list', comparisons => { comparisons.today.find(entry => entry.scope === 'sub1').otherModels = 1; }],
  ['a dropped subscription scope', comparisons => { comparisons.truncated = true; }],
]) {
  test(`#2031 equal use keeps the engine order under ${name}`, () => {
    // A was also used in sub1, but only its sub2 use is listed.
    const value = compared([['A', 100, null, 'sub2'], ['B', 100, null, 'sub1']]);
    assert.deepEqual(ids(value), ['B', 'A'], 'complete lists: the order on screen applies');
    cut(value.details.effortComparisons);
    assert.deepEqual(ids(value), ['A', 'B']);
  });
}

test('D391 capped comparisons keep the visible subscription’s unlisted model and exclude the unticked tool’s', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const feed = engineProviders()['codex-comparison'].display;
  const instant = Date.parse('2026-11-04T12:00:00Z');
  const hidden = 'fedcba9876543210';
  const other = structuredClone(feed.projection.rows[0]);
  other.id = 'zai';
  other.surfaces = ['menu', 'settings'];
  other.accounts[0].subscriptionRef = hidden;
  feed.projection.rows.push(other);
  feed.subscriptions.push({ subscriptionRef: hidden, accounts: [{ tool: other.id, account: other.accounts[0] }] });

  const comparisons = feed.details.effortComparisons;
  const all = comparisons.today.find(scope => scope.scope === 'all');
  const own = comparisons.today.find(scope => scope.scope === feed.subscriptions[0].subscriptionRef);
  const visibleModel = { model: 'unknown', modelDisplay: 'Codex history', tokens: 100, current: null };
  const hiddenModel = { ...visibleModel, modelDisplay: 'Unticked history' };
  all.models.push(visibleModel, hiddenModel);
  own.models.push(visibleModel);
  comparisons.today.push({ scope: hidden, models: [hiddenModel], otherModels: 0 });

  const visible = quotaRows(feed, instant);
  const unlisted = () => modelKeys(feed, visible, 'today', instant, true)
    .filter(key => key.unlisted).map(key => key.model.name);
  assert.deepEqual(unlisted(), ['Codex history'], 'complete scopes');
  own.otherModels = 1;
  assert.deepEqual(unlisted(), ['Codex history'], 'capped visible scope');
  own.otherModels = 0;
  comparisons.truncated = true;
  assert.deepEqual(unlisted(), ['Codex history'], 'truncated comparisons');
});

test('D391 with a subscription off the Dock, All adds up the visible scopes and takes the later level', () => {
  const value = compared([['A', 60, 'low', 'sub1'], ['B', 100, 'high', 'sub2']]);
  value.projection.rows = [{ id: 'codex', surfaces: ['menu'], accounts: [{ subscriptionRef: 'unticked' }] }];
  const scopes = value.details.effortComparisons.today;
  scopes.find(entry => entry.scope === 'sub1').models[0].current.observedAt = '2026-12-13T09:00:00Z';
  scopes.find(entry => entry.scope === 'sub2').models.push(
    { model: 'A', tokens: 60, current: { effort: 'high', observedAt: at } });
  value.details.effortComparisons.ladders.push({ model: 'A', current: 'high', efforts: ['low', 'high'], targets: [] });
  assert.deepEqual(keys(value).map(key => [key.model.id, key.current]), [['A', 'high'], ['B', 'high']]);
});
