// P2-44 (spec section 15): the model keys come from the consented model group and nowhere else.
import assert from 'node:assert/strict';
import test from 'node:test';

const { modelKeys, modelGroup } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');

const now = Date.parse('2026-12-13T12:00:00Z');
const at = '2026-12-13T10:00:00Z';
const model = id => ({ id, name: id, recommended: 'high' });
const row = id => ({ id: 'sub-' + id, row: { id }, account: { subscriptionRef: 'sub-' + id } });
const sessions = [
  { subscriptionRef: 'sub-codex', sessionRef: 's1', model: 'A', effort: 'high', lastObservedAt: at, tokens: { total: 300 } },
  { subscriptionRef: 'sub-claude', sessionRef: 's2', model: 'B', effort: 'high', lastObservedAt: at, tokens: { total: 200 } },
];
const data = group => ({
  subscriptions: [{ subscriptionRef: 'sub-codex' }, { subscriptionRef: 'sub-claude' }],
  details: { publishedModels: [model('A'), model('B')], recentSessions: [], sessions: [], ...(group ? { modelGroup: group } : {}) },
  history: { coverage: 'local-history', usage: { measure: 'total-tokens', today: { sessions } } },
});
const ids = keys => keys.map(key => key.model.id);

test('P2-44 without a group the legacy keys stay (an engine that does not send it)', () => {
  assert.deepEqual(ids(modelKeys(data(undefined), [row('codex'), row('claude')], 'today', now, true)), ['A', 'B']);
});

test('P2-44 no consent and no details give the same empty keys', () => {
  const none = { state: 'no_consent', providers: [] };
  assert.deepEqual(modelKeys(data(none), [row('codex')], 'today', now, true), []);
  const noDetails = { ...data(undefined), details: undefined };
  assert.deepEqual(modelKeys(noDetails, [row('codex')], 'today', now, true), []);
  assert.equal(modelGroup(noDetails).state, 'no_consent');
});

test('P2-44 no_models is its own state and also shows no keys', () => {
  const state = { state: 'no_models', providers: [] };
  assert.deepEqual(modelKeys(data(state), [row('codex')], 'today', now, true), []);
  assert.equal(modelGroup(data(state)).state, 'no_models');
});

test('P2-44 consent to one provider changes that provider only', () => {
  const rows = [row('codex'), row('claude')];
  const one = data({ state: 'ready', providers: [{ rowId: 'codex', models: ['A'] }] });
  assert.deepEqual(ids(modelKeys(one, rows, 'today', now, true)), ['A']);
  assert.deepEqual(ids(modelKeys(one, [row('codex')], 'today', now, false)), ['A']);
  assert.deepEqual(ids(modelKeys(one, [row('claude')], 'today', now, false)), []);
  const two = data({ state: 'ready', providers: [{ rowId: 'codex', models: ['A'] }, { rowId: 'claude', models: ['B'] }] });
  assert.deepEqual(ids(modelKeys(two, rows, 'today', now, true)), ['A', 'B']);
  assert.deepEqual(ids(modelKeys(two, [row('codex')], 'today', now, false)), ['A']);
});
