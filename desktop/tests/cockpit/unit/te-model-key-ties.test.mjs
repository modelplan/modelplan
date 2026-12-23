// The page's fallback ranking (no engine comparisons): most used first; on equal use the key showing ★ first, then
// subscription order. A fallback key has no current effort, so none shows ★ and subscription order decides.
import assert from 'node:assert/strict';
import test from 'node:test';

const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');

const now = Date.parse('2026-12-13T12:00:00Z');
const at = '2026-12-13T10:00:00Z';
const model = (id, recommended) => ({ id, name: id, recommended, efforts: [{ effort: 'low' }, { effort: 'high' }] });
const row = { id: 'codex', consent: 'allowed', state: 'fresh', surfaces: [], accounts: [] };
const rows = ['sub1', 'sub2'].map(id => ({ id, row, account: { subscriptionRef: id } }));

// The scopes arrive with the later subscription first, so the incoming order alone would list B before A.
const data = (tokensA, tokensB) => ({
  projection: { rows: [row] },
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
    projection: { rows: [row] },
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
