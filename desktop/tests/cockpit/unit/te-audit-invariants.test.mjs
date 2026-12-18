// SPDX-License-Identifier: MIT
// D863: the audit's judge and known-bug bookkeeping are pure; prove each invariant fires on a state that breaks it and stays quiet on a clean one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { INVARIANTS, judge, whoIs } from '../audit/invariants.mjs';
import { KNOWN, classify } from '../audit/known.mjs';
import { SCENARIOS } from '../audit/open.mjs';

const clean = () => ({ dupIds: [], unresolved: [], clipped: [], images: [], backgrounds: [], lanes: [], readings: 0, modelKeys: [], usageBars: 0, gaps: 0, text: 'ok', attrText: '', legend: [], points: 0 });
const who = (over = {}) => ({ rows: ['A', 'B'], failed: [], consent: [], unknownReset: [], api: [], peak: [], ...over });
const ctx = (over = {}) => ({ scenario: 's', view: { kind: 'deck', page: 0, range: 'today', scope: 'all', selected: null }, who: who(), errors: [], brandFiles: new Set(['codex.svg']), expect: {}, ...over });
const ids = list => [...new Set(list.map(v => v.invariant))];

test('D863: a clean state breaks no invariant', () => assert.deepEqual(judge(clean(), ctx()), []));
test('D863: sixteen invariants are declared and each has a rule text', () => {
  assert.equal(INVARIANTS.filter(i => !i.id.startsWith('provider-')).length, 16);
  assert.equal(new Set(INVARIANTS.map(i => i.id)).size, INVARIANTS.length);
  assert.ok(INVARIANTS.every(i => i.id && i.rule));
});
test('D863: unreadable, consent-less and unknown-reset rows may not draw usable spans or recoveries', () => {
  const lanes = [{ label: 'A', classes: ['te-tape-available', 'te-tape-reset'] }, { label: 'B', classes: ['te-tape-unavailable'] }];
  assert.deepEqual(ids(judge({ ...clean(), lanes }, ctx({ who: who({ failed: ['A'] }) }))), ['unreadable-no-usable-span', 'unreadable-no-forecast']);
  assert.deepEqual(ids(judge({ ...clean(), lanes }, ctx({ who: who({ consent: ['A'] }) }))), ['consent-no-usable-span']);
  assert.deepEqual(ids(judge({ ...clean(), lanes }, ctx({ who: who({ unknownReset: ['A'] }) }))), ['unknown-reset-no-recovery']);
  assert.deepEqual(ids(judge({ ...clean(), lanes }, ctx({ who: who({ api: ['A'] }) }))), ['api-no-reset']);
  assert.deepEqual(judge({ ...clean(), lanes }, ctx({ who: who({ failed: ['B'] }) })), []);
});
test('D863: a selected subscription owns every lane of the page, whatever the lane is labelled', () => {
  const lanes = [{ label: 'Week', classes: ['te-tape-available'] }];
  const view = { kind: 'deck', page: 0, range: 'today', scope: 0, selected: 'A' };
  assert.deepEqual(ids(judge({ ...clean(), lanes }, ctx({ view, who: who({ failed: ['A'] }) }))), ['unreadable-no-usable-span']);
});
test('D863: a canary of an unconsented subscription is a leak, on screen or in a label', () => {
  const e = { consentCanary: 'CANARY-PROJ' };
  assert.deepEqual(judge({ ...clean(), text: 'x CANARY-PROJ y' }, ctx({ expect: e })).map(v => v.invariant), ['consent-no-leak']);
  assert.deepEqual(judge({ ...clean(), attrText: 'CANARY-PROJ' }, ctx({ expect: e })).map(v => v.invariant), ['consent-no-leak']);
  assert.deepEqual(judge(clean(), ctx({ expect: e })), []);
});
test('D863: with nothing allowed, readings, model keys, usage bars and drawn lanes are all violations', () => {
  const s = { ...clean(), readings: 1, modelKeys: ['Alpha'], usageBars: 2, lanes: [{ label: 'A', classes: ['te-tape-available'] }] };
  assert.equal(judge(s, ctx({ expect: { noData: 'no-subscription-no-data' } })).length, 4);
});
test('D863: ids, references, legends, clipping, logos, errors and bad text', () => {
  const s = { ...clean(), dupIds: ['x'], unresolved: ['y'], legend: ['L'], clipped: ['outside: t'], text: 'a NaN b',
    images: [{ path: '/assets/brands/codex.svg', loaded: true }, { path: '/elsewhere/x.png', loaded: true }, { path: '/assets/brands/codex.svg', loaded: false }], backgrounds: ['x.png'] };
  assert.deepEqual(ids(judge(s, ctx({ errors: ['console: boom'] }))), ['ids-unique', 'refs-resolve', 'legend-drawn', 'no-clipped-text', 'logos-library-only', 'no-console-errors', 'no-bad-text']);
  assert.deepEqual(judge({ ...clean(), legend: ['L'], points: 3 }, ctx()), []);
  // D878: the library's ringed mark as a header background is allowed; any other background image is not.
  const ring = { ...clean(), backgrounds: ['http://x/assets/te/logo/ring-silver-ink-32.svg', 'http://x/assets/te/logo/ring-black-ink-24.svg'] };
  assert.deepEqual(judge(ring, ctx()), []);
  assert.deepEqual(ids(judge({ ...clean(), backgrounds: ['http://x/assets/te/logo/other.svg'] }, ctx())), ['logos-library-only']);
});
test('D863: a peak band needs a confirmed peak, and a confirmed one inside the range must be drawn', () => {
  const lanes = [{ label: 'A', classes: ['te-tape-peak'] }];
  assert.deepEqual(ids(judge({ ...clean(), lanes }, ctx())), ['peak-only-confirmed']);
  assert.deepEqual(judge({ ...clean(), lanes }, ctx({ who: who({ peak: ['A'] }), expect: { peakDrawn: true } })), []);
  assert.deepEqual(ids(judge({ ...clean(), lanes: [{ label: 'A', classes: ['te-tape-available'] }] }, ctx({ who: who({ peak: ['A'] }), expect: { peakDrawn: true } }))), ['peak-drawn']);
});
test('AUD-10: a confirmed peak whose lane is missing entirely is a peak-drawn violation', () => {
  const peak = ctx({ who: who({ peak: ['A'] }), expect: { peakDrawn: true } });
  assert.deepEqual(ids(judge(clean(), peak)), ['peak-drawn']);
  assert.deepEqual(ids(judge({ ...clean(), lanes: [{ label: 'B', classes: ['te-tape-available'] }] }, peak)), ['peak-drawn']);
  // a selected subscription that is not the peak owner expects nothing
  assert.deepEqual(judge(clean(), ctx({ who: who({ peak: ['A'] }), expect: { peakDrawn: true }, view: { kind: 'deck', page: 0, range: 'today', scope: 1, selected: 'B' } })), []);
});
test('D863: whoIs reads failed, consent, unknown-reset, api and peak rows from the wire data', () => {
  const win = (remainingPercent, resetsAt) => ({ remainingPercent, resetsAt });
  const row = (id, state, extra = {}, windows = [win(50, 'x')]) => ({ id, state, consent: 'allowed', name: { en: id, zh: id + 'z' }, accounts: [{ windows, ...extra }] });
  const data = { projection: { rows: [row('ok', 'fresh'), row('bad', 'failed'), { ...row('nc', 'needs_consent'), consent: 'unset' }, row('u', 'fresh', {}, [win(0, null)]), row('k', 'fresh', { kind: 'api' }), row('zc', 'fresh')] },
    details: { peaks: [{ rowId: 'zc', status: 'confirmed' }, { rowId: 'ok', status: 'tentative' }] } };
  assert.deepEqual(whoIs(data, 'zh'), { rows: ['okz', 'badz', 'ncz', 'uz', 'kz', 'zcz'], failed: ['badz'], consent: ['ncz'], unknownReset: ['uz'], api: ['kz'], peak: ['zcz'] });
});
test('D863: a known bug is expected while it reproduces and flips when it stops, but only a full run judges that', () => {
  const v = { invariant: 'no-clipped-text', scenario: 's1', view: { kind: 'deck', page: 1 }, detail: 'outside: x' };
  const known = [{ id: 'K1', invariant: 'no-clipped-text', scenario: 's1', ref: 'r' }, { id: 'K2', invariant: 'ids-unique', scenario: '*', ref: 'r' }];
  const one = classify([v], new Set(['s1']), { known });
  assert.equal(one.unexpected.length, 0);
  assert.deepEqual(one.flipped, []);
  assert.deepEqual(classify([v], new Set(['s1']), { full: true, known }).flipped.map(e => e.id), ['K2']);
  assert.equal(classify([{ ...v, scenario: 's2' }], new Set(['s2']), { known }).unexpected.length, 1);
  const scoped = [{ ...known[0], scopes: [0] }];
  assert.equal(classify([{ ...v, view: { ...v.view, scope: 0 } }], new Set(['s1']), { known: scoped }).unexpected.length, 0);
  assert.equal(classify([{ ...v, view: { ...v.view, scope: 'all' } }], new Set(['s1']), { known: scoped }).unexpected.length, 1);
  assert.deepEqual(classify([], new Set(['s1']), { full: true, known }).flipped.map(e => e.id), ['K1', 'K2']);
});
test('D863: every known bug names an invariant that exists and an issue to flip it with', () => {
  const ids = new Set(INVARIANTS.map(i => i.id));
  for (const e of KNOWN) { assert.ok(ids.has(e.invariant), e.id); assert.match(e.ref, /^modelplan\/modelplan#\d+$/, e.id); assert.ok(e.scenario === '*' || SCENARIOS[e.scenario], e.id); }
  assert.equal(new Set(KNOWN.map(e => e.id)).size, KNOWN.length);
});
test('D863: every audited scenario names its scene and a label', () => {
  for (const [id, s] of Object.entries(SCENARIOS)) assert.ok(s.scene && s.label, id);
  for (const id of ['normal', 'pending-consent', 'read-failed', 'stale', 'exhausted-known-reset', 'exhausted-unknown-reset', 'no-subscription', 'api-key', 'zcode-peak']) assert.ok(SCENARIOS[id], id);
});

test('provider contract detects loss of each rendered surface while its wire evidence stays present', () => {
  const provider = { id: 'codex', name: 'Codex', model: 'gpt', modelName: 'GPT' };
  const withData = { ref: 'member', quota: true, usage: 100, bound: true };
  const facts = { quota: ['member:week'], usage: [['usage:today:member:gpt', 100]],
    sessions: ['member'], projects: 1, chart: ['GPT · Medium'], keys: ['GPT'], cards: [{ member: 'member', quota: 1, usage: true }] };
  for (const [kind, page, field, otherData, surface] of [
    ['deck', 0, 'quota', ['other:week'], 'Quota'],
    ['deck', 1, 'usage', [['usage:today:other:gpt', 100]], 'Usage'],
    ['deck', 2, 'sessions', ['other'], 'Destination sessions'],
    ['deck', 2, 'projects', 0, 'Destination projects'],
    ['deck', 3, 'chart', ['Claude · Medium'], 'Models chart'],
    ['deck', 3, 'keys', ['Claude'], 'Model keys'],
    ['glance', 0, 'cards', [{ member: 'other', quota: 1 }], 'Widget card'],
    ['glance', 0, 'cards', [{ member: 'member', quota: 1, usage: false }], 'Widget card usage'],
  ]) {
    const state = ctx({ view: { kind, page, range: 'today', scope: 0 }, who: who({ withData }), expect: { provider, variant: 'bound' } });
    assert.deepEqual(judge({ ...clean(), provider: facts }, state), []);
    const broken = { ...clean(), provider: { ...facts, [field]: otherData } };
    assert.deepEqual(judge(broken, state), [{ invariant: 'provider-data-visible', detail: surface + ': Codex has no matching rendered data' }]);
  }
});

// Use the contract fixture inventory to exercise the same generated descriptor
// that a real surface consumes. A hard-coded provider branch fails the canary.
test('provider surface contract follows descriptor changes', async () => {
  const {providers, provider} = await import('../../../cockpit/.tmp/compiled/src/providers.js');
  const {sessionTool, toolDevelopers} = await import('../../../cockpit/.tmp/compiled/src/session-binding.js');
  const {establishedButUnreadable} = await import('../../../cockpit/.tmp/compiled/src/members.js');
  const {abbreviation} = await import('../../../cockpit/.tmp/compiled/src/calendar-data.js');
  const {PROVIDER_SCENARIOS} = await import('../fidelity/fixtures.mjs');
  for (const {provider: fixture} of Object.values(PROVIDER_SCENARIOS)) {
    const descriptor = provider(fixture.source);
    assert.equal(descriptor?.id, fixture.id, fixture.source);
    assert.equal(sessionTool(fixture.source), fixture.id);
    assert.equal(toolDevelopers[fixture.id] ?? '', descriptor.developer);
  }
  const descriptor = providers.find(p => p.establishedPlaceholder);
  assert.ok(descriptor);
  const account = {route:'unknown', valueState:'none'};
  const row = {id:descriptor.id};
  const original = descriptor.establishedPlaceholder;
  const abbr = descriptor.abbreviation;
  try {
    assert.equal(establishedButUnreadable(row, account), true);
    descriptor.establishedPlaceholder = false;
    assert.equal(establishedButUnreadable(row, account), false, 'surface must honor the changed capability');
    descriptor.abbreviation = 'XY';
    assert.equal(abbreviation(row.id, null, 'Provider'), 'XY');
  } finally {
    descriptor.establishedPlaceholder = original;
    descriptor.abbreviation = abbr;
  }
});
