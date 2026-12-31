// #4078: Today and 7 days rank models by tokens of that range only. A live or recent session states its total over all
// its recorded days, and only a history window's session states the tokens of its range.
import assert from 'node:assert/strict';
import test from 'node:test';

const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');

const now = Date.parse('2026-12-13T12:00:00Z');
const at = '2026-12-13T10:00:00Z';
const later = '2026-12-13T11:00:00Z';
const model = id => ({ id, name: id, recommended: 'high', efforts: [{ effort: 'low' }, { effort: 'high' }] });
const rows = [{ id: 'sub1', account: { subscriptionRef: 'sub1' } }];
const account = subscriptionRef => ({ subscriptionRef, route: 'subscription', valueState: 'current' });

// One codex subscription in the Dock, so a codex session without a bound source is admitted under All.
const feed = ({ history = [], sessions = [], recentSessions = [] }) => {
  const window = { sessions: history };
  return {
    subscriptions: [{ subscriptionRef: 'sub1' }],
    projection: { rows: [{ id: 'codex', surfaces: ['dock'], accounts: [account('sub1')] }] },
    details: { publishedModels: ['A', 'B', 'C'].map(model), sessions, recentSessions },
    history: { coverage: 'local-history', usage: { measure: 'total-tokens', today: window, recent7d: window } },
  };
};
const thread = (sessionRef, id, subscriptionRef = null) => ({ source: 'codex', sessionRef, subscriptionRef, model: id,
  effort: 'high', lastObservedAt: at });
const counted = (sessionRef, id, total, subscriptionRef = null) => ({ ...thread(sessionRef, id, subscriptionRef),
  tokens: { total } });
const used = (data, range) => modelKeys(data, rows, range, now, true).map(key => [key.model.id, key.tokens]);

for (const range of ['today', '7d']) {
  for (const [list, total] of [['sessions', 'observedTotalTokens'], ['recentSessions', 'totalTokens']]) {
    test(`#4078 ${range}: a session without a bound source adds no total over all days (${list})`, () => {
      const data = feed({ history: [counted('s1', 'A', 200, 'sub1')], [list]: [{ ...thread('s2', 'B'), [total]: 5000 }] });
      assert.deepEqual(used(data, range), [['A', 200], ['B', 0]]);
    });
  }

  test(`#4078 ${range}: the range count stays with its model when a later observation names another`, () => {
    const data = feed({ history: [counted('s1', 'A', 200), counted('s2', 'C', 100)],
      sessions: [{ ...thread('s1', 'B'), lastObservedAt: later, observedTotalTokens: 5000 }] });
    assert.deepEqual(used(data, range), [['A', 200], ['C', 100], ['B', 0]]);
  });
}

test('#4078 a range count stays when only a live observation of the thread names its subscription', () => {
  const data = feed({ history: [counted('s1', 'A', 200)],
    sessions: [{ ...thread('s1', 'A', 'sub1'), observedTotalTokens: 5000 }] });
  assert.deepEqual(used(data, 'today'), [['A', 200]]);
});

// With engine comparisons and a subscription off the Dock, the page adds the share without a bound source to the
// engine's ranking. That share is of the range too.
test('#4078 a session without a bound source does not move a model in the engine ranking', () => {
  const entries = [{ model: 'A', tokens: 200 }, { model: 'C', tokens: 100 }];
  const data = feed({ recentSessions: [{ ...thread('s2', 'C'), totalTokens: 5000 }] });
  data.history = undefined;
  data.subscriptions.push({ subscriptionRef: 'off' });
  data.projection.rows.push({ id: 'claude', surfaces: [], accounts: [account('off')] });
  data.details.publication = { publicationId: 'p', models: [] };
  data.details.effortComparisons = { publicationId: 'p', fallbackLadders: [], ladders: [],
    today: ['all', 'sub1'].map(scope => ({ scope, models: entries })) };
  assert.deepEqual(modelKeys(data, rows, 'today', now, true).map(key => key.model.id), ['A', 'C']);
});
