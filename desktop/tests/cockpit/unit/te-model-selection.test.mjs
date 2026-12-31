// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from "../compiled-study-link.mjs";
linkCompiledStudy();
const quota = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { dotMatrix, effortMark } = await import('../../../cockpit/.tmp/compiled/src/skins/te/dot.js');
const { setHiddenMembers } = await import('../../../cockpit/.tmp/compiled/src/members.js');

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
test('#2119 All reads the current evidence of Go only when Go left out exactly what is hidden here', t => {
  const SHOWN = 'a'.repeat(16), HIDDEN = 'b'.repeat(16);
  const account = ref => ({ route: 'runtime', valueState: 'current', subscriptionRef: ref });
  const observedAt = new Date(now - 60000).toISOString();
  const feed = applied => ({
    projection: { rows: [{ id: 'codex', surfaces: ['dock'], accounts: [account(SHOWN), account(HIDDEN)] }] },
    subscriptions: [{ subscriptionRef: SHOWN }, { subscriptionRef: HIDDEN }],
    details: { effortComparisons: { ...(applied && { hiddenSubscriptions: applied }),
      recent30d: [{ scope: 'all', models: [{ model: 'working', current: { effort: 'high', observedAt } }] }] } },
  });
  const inAll = applied => quota.selectedModelID('', keys, feed(applied), [{ id: SHOWN, account: account(SHOWN) }], true, now);
  t.after(() => setHiddenMembers([]));
  setHiddenMembers([HIDDEN]);
  assert.equal(inAll([HIDDEN]), 'working', 'the reply left out the hidden one');
  assert.equal(inAll(undefined), 'popular', 'the reply still counts the hidden one');
  setHiddenMembers([]);
  assert.equal(inAll(undefined), 'working', 'nothing is hidden');
  assert.equal(inAll([HIDDEN]), 'popular', 'a reply from before the subscription was shown again');
});
test('#2977 a running session known only from history counts as running, by the rule of Where', () => {
  const past = (sessionRef, model, minutes, running) => ({ ...session(model, minutes), sessionRef, running });
  const feed = (usage, detail = []) => ({ projection: { rows: [] }, subscriptions: [{ subscriptionRef: 'sub' }],
    details: { sessions: detail }, history: { coverage: 'local-history', usage: { measure: 'total-tokens', ...usage } } });
  const idle = past('b', 'latest', 1, false);
  const listed = (...sessions) => ({ recent30d: { sessions } });
  assert.equal(choose('', keys, feed(listed(past('a', 'working', 2, true), idle))), 'working');
  assert.equal(choose('', keys, feed({ today: { sessions: [past('a', 'working', 2, true)] }, ...listed(idle) })), 'working',
    'a list capped for 30 days, not for today');
  assert.equal(choose('', keys, feed(listed(past('a', 'working', 10, true), idle))), 'latest', 'ten minutes old no longer runs');
  assert.equal(choose('', keys, feed(listed(past('a', 'working', 2, true), idle),
    [{ ...session('working', 2, 'idle'), sessionRef: 'a' }])), 'latest', 'its detail row replaces the history flag');
});
test('#2119 unfamiliar tier uses its published label', () => {
  assert.equal(effortMark('extreme'), 'EXTR');
  const short = { minimal: 'MIN', none: 'NONE', 'non-reasoning': 'NR', 'non-reasoning-high': 'NR', reasoning: 'R', observed: 'OBS', ultra: 'ULT' };
  for (const [effort, mark] of Object.entries(short)) assert.equal(effortMark(effort), mark, effort);
  // Any other id stops at its first - or _, so no mark ends in a separator.
  for (const [effort, mark] of [['extra-4', 'EXTR'], ['max-thinking', 'MAX'], ['pro_high', 'PRO']]) assert.equal(effortMark(effort), mark, effort);
});

test('#4062 an absent score cannot light a recommendation on the dial or small display', async () => {
  const { paintDial } = await import('../../../cockpit/.tmp/compiled/src/skins/te/controls.js');
  const key = { model: { id: 'old', recommended: 'high', efforts: [] }, base: null, current: null };
  const marks = new Set();
  const labels = Array.from({ length: 5 }, (_, i) => ({
    classList: { toggle: (name, lit) => { if (lit) marks.add(name + i); } },
  }));
  const face = { style: { setProperty() {} }, querySelectorAll: () => [] };
  const dial = { setAttribute() {} };
  const c = { get: () => dial, text: () => '', buttons: () => [],
    root: { querySelector: () => face, querySelectorAll: () => labels } };
  paintDial(c, key);
  assert.equal(dial.disabled, true);
  assert.deepEqual([...marks], []);
  assert.doesNotMatch(dotMatrix(key, null, false, 'Astra', ''), /★|class="star"/);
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
