// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from "../compiled-study-link.mjs";
linkCompiledStudy();
const quota = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { dotMatrix, effortMark } = await import('../../../cockpit/.tmp/compiled/src/skins/te/dot.js');

const now = Date.parse('2026-12-18T12:00:00Z');
const keys = ['popular', 'latest', 'working'].map(id => ({ model: { id } }));
const rows = [{ id: 'sub', account: { subscriptionRef: 'sub' } }];
const session = (model, minutes, state) => ({ model, state, subscriptionRef: 'sub', lastObservedAt: new Date(now - minutes * 60000).toISOString() });
const data = { projection: { rows: [] }, subscriptions: [{ subscriptionRef: 'sub' }], details: { sessions: [session('working', 2, 'running'), session('latest', 1, 'idle')] } };
const choose = (previous, available = keys, feed = data) => quota.selectedModelID(previous, available, feed, rows, true, now);

test('#2119 entry prefers a running model, then the latest observation', () => {
  assert.equal(choose(''), 'working');
  assert.equal(choose('', keys, { ...data, details: { sessions: [session('working', 2, 'idle'), session('latest', 1, 'idle')] } }), 'latest');
  assert.deepEqual(keys.map(key => key.model.id), ['popular', 'latest', 'working']);
});
test('#2119 range change keeps the listed selection', () => {
  assert.equal(choose('latest', keys.slice(0, 2)), 'latest');
});
test('#2119 page change and later sessions keep the selection', () => {
  assert.equal(choose('popular'), 'popular');
});
test('#2119 missing selection falls back to the last used listed model', () => {
  assert.equal(choose('working', keys.slice(0, 2)), 'latest');
  assert.equal(choose('working', []), '');
});
test('#2119 unfamiliar tier uses its published label', () => {
  assert.equal(effortMark('extreme'), 'EXTR');
});

test('#2495 an unfamiliar base tier is squeezed like MAX beside the preview caption', () => {
  const squeezed = base => / textLength="36" lengthAdjust="spacingAndGlyphs">now /.test(
    dotMatrix({ base, current: base, model: { efforts: [] } }, 'high', true, 'Try', 'now ' + effortMark(base)));
  assert.deepEqual(['extreme', 'max', 'xhigh', 'high'].map(squeezed), [true, true, false, false]);
});

test('#2119 destination state with no usable timestamp is blank', async () => {
  const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
  const session = { source: 'codex', sessionRef: 's', subscriptionRef: null, model: 'unknown',
    projectKind: 'none', projectState: 'none', tokens: { total: 10 }, lastObservedAt: '', running: false };
  const usage = { bindings: [], sessions: [session], projects: [], otherSessions: { count: 0 }, otherProjects: { count: 0 } };
  const feed = { subscriptions: [], history: { coverage: 'local-history', usage: { measure: 'total-tokens', recent30d: usage } } };
  const { top } = whereHTML(feed, [], [], undefined, '30d', { locale: 'en' }, now, now, () => '');
  assert.match(top, /class="te-where-status" role="cell"><\/small>/);
});
