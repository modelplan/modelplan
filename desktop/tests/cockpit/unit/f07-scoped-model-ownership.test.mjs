// F07: a verified scope's scoped model aggregates own token ranking; listed sessions never add tokens to a model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertChartOrder } from '../chart-order.mjs';

const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');

const now = Date.parse('2026-12-13T12:00:00Z');
const at = '2026-12-13T10:00:00Z';
const model = id => ({ id, name: id, recommended: 'high' });
const row = { id: 'codex', consent: 'allowed', state: 'fresh' };
const rows = [{ id: 'sub1', row, account: { subscriptionRef: 'sub1' } }];

// One session of 300 tokens spans A (200, scoped) and B (100). The capped scoped list holds A only (B was trimmed) and the
// listed session names B as its representative model.
const data = (scopedModels, withSession = true) => ({
  projection: { rows: [row] },
  subscriptions: [{ subscriptionRef: 'sub1' }],
  details: { publishedModels: [model('A'), model('B')], recentSessions: [], sessions: [] },
  history: { coverage: 'local-history', usage: { measure: 'total-tokens',
    today: { subscriptionProjects: [{ subscriptionRef: 'sub1', models: scopedModels }],
      sessions: withSession ? [{ source: 'codex', subscriptionRef: 'sub1', sessionRef: 's1', model: 'B', effort: 'high', lastObservedAt: at, tokens: { total: 300 } }] : [] } } },
});

test('F07 a trimmed scoped list ranks A 200 first, not the session total under B 300', () => {
  const keys = modelKeys(data([{ model: 'A', tokens: 200, effort: 'low', lastObservedAt: at }]), rows, 'today', now);
  assert.deepEqual(keys.map(k => [k.model.id, k.tokens]), [['A', 200]]);
});

test('F07 the mixed session is not counted under B when both models are scoped', () => {
  const keys = modelKeys(data([{ model: 'A', tokens: 200, effort: 'low', lastObservedAt: at },
    { model: 'B', tokens: 100, effort: 'high', lastObservedAt: at }]), rows, 'today', now);
  assertChartOrder(keys.map((k, i) => ({ id: k.model.id, pos: i })), ['A', 'B'], 'scoped model keys');
  assert.deepEqual(keys.map(k => k.tokens), [200, 100]);
});

test('F07 without scoped aggregates the listed sessions still rank models', () => {
  const none = data(undefined);
  delete none.history.usage.today.subscriptionProjects[0].models;
  assert.deepEqual(modelKeys(none, rows, 'today', now).map(k => [k.model.id, k.tokens]), [['B', 300]]);
});
