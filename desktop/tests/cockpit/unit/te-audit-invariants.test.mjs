// SPDX-License-Identifier: MIT
// D863: the audit's judge and known-bug bookkeeping are pure; prove each invariant fires on a state that breaks it and stays quiet on a clean one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { INVARIANTS, judge, providerWithData, whoIs } from '../audit/invariants.mjs';
import { ALL_KNOWN, KNOWN, classify } from '../audit/known.mjs';
import { SCENARIOS } from '../audit/open.mjs';
import { FAST } from '../audit/matrix.mjs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();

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
test('#2837: a failed lane keeps reset, peak and announced marks only beside the retained band of its last value', () => {
  const failed = ctx({ who: who({ failed: ['A'] }) });
  const marks = ['te-tape-retained-reset', 'te-tape-announced', 'te-tape-glance-announced', 'te-tape-glance-confirmed', 'te-tape-peak'];
  const published = ctx({ who: who({ failed: ['A'], peak: ['A'] }) });
  assert.deepEqual(judge({ ...clean(), lanes: [{ label: 'A', classes: ['te-tape-retained', ...marks] }] }, published), []);
  assert.equal(judge({ ...clean(), lanes: [{ label: 'A', classes: marks }] }, published).length, marks.length);
  const current = ['te-tape-available', 'te-tape-reset', 'te-tape-gap'];
  assert.equal(judge({ ...clean(), lanes: [{ label: 'A', classes: ['te-tape-retained', ...current] }] }, failed).length, current.length);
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
// The title keeps its decision-test wording; "confirmed" here now means any published peak, tentative ones included.
test('D863: a peak band needs a confirmed peak, and a confirmed one inside the range must be drawn', () => {
  const lanes = [{ label: 'A', classes: ['te-tape-peak'] }];
  assert.deepEqual(ids(judge({ ...clean(), lanes }, ctx())), ['peak-only-published']);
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
  assert.deepEqual(whoIs(data, 'zh'), { rows: ['okz', 'badz', 'ncz', 'uz', 'kz', 'zcz'], failed: ['badz'], consent: ['ncz'], unknownReset: ['uz'], api: ['kz'], peak: ['okz', 'zcz'] });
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
  for (const e of ALL_KNOWN) {
    assert.match(e.ref, /^modelplan\/modelplan#\d+$/, e.id);
    if (e.harness === 'reader') {
      assert.ok(e.scenario && e.actual && e.expected && e.actual !== e.expected, e.id);
    } else assert.ok(KNOWN.includes(e), e.id);
  }
  assert.equal(new Set(ALL_KNOWN.map(e => e.id)).size, ALL_KNOWN.length);
});
test('D863: every audited scenario names its scene and a label', () => {
  for (const [id, s] of Object.entries(SCENARIOS)) assert.ok(s.scene && s.label, id);
  for (const id of ['normal', 'pending-consent', 'read-failed', 'stale', 'exhausted-known-reset', 'exhausted-unknown-reset', 'no-subscription', 'api-key', 'zcode-peak']) assert.ok(SCENARIOS[id], id);
});

test('provider contract detects loss of each rendered surface while its wire evidence stays present', () => {
  const provider = { id: 'codex', name: 'Codex', model: 'gpt', modelName: 'GPT' };
  const withData = { ref: 'member', quota: true, usage: 100, bound: true };
  const facts = { quota: ['member:week'], usage: [['usage:today:member:gpt', 100]],
    sessions: ['member'], projects: 1, chart: ['GPT · Medium'], keys: ['GPT'], cards: [{ member: 'member', quota: 1 }] };
  for (const [kind, page, field, otherData, surface] of [
    ['deck', 0, 'quota', ['other:week'], 'Quota'],
    ['deck', 1, 'usage', [['usage:today:other:gpt', 100]], 'Usage'],
    ['deck', 2, 'sessions', ['other'], 'Destination sessions'],
    ['deck', 2, 'projects', 0, 'Destination projects'],
    ['deck', 3, 'chart', ['Claude · Medium'], 'Models chart'],
    ['deck', 3, 'keys', ['Claude'], 'Model keys'],
    ['glance', 0, 'cards', [{ member: 'other', quota: 1 }], 'Widget card'],
  ]) {
    const state = ctx({ view: { kind, page, range: 'today', scope: 0 }, who: who({ withData }), expect: { provider, variant: 'bound' } });
    assert.deepEqual(judge({ ...clean(), provider: facts }, state), []);
    const broken = { ...clean(), provider: { ...facts, [field]: otherData } };
    assert.deepEqual(judge(broken, state), [{ invariant: 'provider-data-visible', detail: surface + ': Codex has no matching rendered data' }]);
  }
});

test('#3239: the fast subset runs the production quota scenario of all 13 quota readers', () => {
  const production = Object.keys(SCENARIOS).filter(id => id.endsWith('-production-quota-only'));
  assert.equal(production.length, 13);
  assert.deepEqual(production.filter(id => !FAST.scenarios.includes(id)), []);
});

test('#3239: a production quota scenario owes its figure on Quota and on its Glance card', () => {
  const provider = { name: 'Kimi' };
  const judged = (scenario, view, facts) => judge({ ...clean(), provider: { quota: ['member:week'], usage: [], sessions: [],
    projects: 0, keys: [], nonRingPoints: 0, figures: [], cards: [], ...facts } }, ctx({ scenario, view,
    who: who({ withData: { ref: 'member', quota: true, usage: 0, bound: false } }), expect: { provider, variant: 'quota-only' } }))
    .map(v => v.detail);
  const card = (figures, member = 'member') => ({ member, quota: 1, figures });
  for (const [scenario, right, wrong] of [
    ['provider-kimi-production-quota-only', '60%', ['61%', '40%', 'US$60.00']],
    ['provider-deepseek-production-quota-only', 'US$60.00', ['US$61.00', 'US$160.00', '60%']],
  ]) {
    const quota = { kind: 'deck', page: 0, range: 'today', scope: 'all' }, glance = { ...quota, kind: 'glance' };
    assert.deepEqual(judged(scenario, quota, { figures: [right] }), []);
    assert.deepEqual(judged(scenario, glance, { cards: [card([right])] }), []);
    for (const text of wrong) {
      assert.deepEqual(judged(scenario, quota, { figures: [text] }), ['Quota figure'], text);
      assert.deepEqual(judged(scenario, glance, { cards: [card([text])] }), ['Glance card figure'], text);
    }
    assert.deepEqual(judged(scenario, quota, {}), ['Quota figure']);
    // The figure has to stand on this subscription's own card, not anywhere on the Glance.
    assert.deepEqual(judged(scenario, glance, { figures: [right], cards: [card([]), card([right], 'other')] }), ['Glance card figure']);
  }
  // A windowed plan owes its figure on the selected page too; a pay-as-you-go balance is judged on All.
  const selected = { kind: 'deck', page: 0, range: 'today', scope: 0 };
  assert.deepEqual(judged('provider-kimi-production-quota-only', selected, {}), ['Quota figure']);
  assert.deepEqual(judged('provider-deepseek-production-quota-only', selected, {}), []);
});

test('quota-only Models allows unused rings and rejects usage points and enabled keys', () => {
  const provider = { name: 'Kimi' };
  const state = ctx({
    view: { kind: 'deck', page: 3, range: 'today', scope: 'all' },
    who: who({ withData: { ref: 'member', quota: true, usage: 0, bound: false } }),
    expect: { provider, variant: 'quota-only' },
  });
  const facts = { chart: ['Kimi · unused'], nonRingPoints: 0, keys: [] };
  assert.deepEqual(judge({ ...clean(), provider: facts }, state), []);
  for (const invalid of [{ nonRingPoints: 1 }, { keys: ['Kimi'] }]) {
    assert.deepEqual(judge({ ...clean(), provider: { ...facts, ...invalid } }, state), [{
      invariant: 'provider-data-visible', detail: 'Models (unexpected model data on quota-only input): Kimi has no matching rendered data',
    }]);
  }
});

test('an unused published ring is not evidence that local or historic usage reached Models', () => {
  const provider = { name: 'Kimi', id: 'kimi', model: 'kimi-k2.6', modelName: 'Kimi K2.6' };
  const label = 'Kimi K2.6 · Unused';
  for (const [variant, range, detail] of [['local-counts', 'today', 'Local-count Models chart'], ['older-session', '30d', 'Historic Models chart']]) {
    const state = ctx({ view: { kind: 'deck', page: 3, range, scope: 'all' }, who: who({ withData: { ref: 'member', quota: true, usage: 9300 } }),
      expect: { provider, variant } });
    const facts = { chart: [label], usedChart: [label], keys: [provider.modelName] };
    assert.deepEqual(judge({ ...clean(), provider: facts }, state), []);
    assert.deepEqual(judge({ ...clean(), provider: { ...facts, usedChart: [] } }, state), [{ invariant: 'provider-field-regression', detail }]);
  }
});

test('a count-only tool with no subscription owes its model key on Models, and no chart', () => {
  const provider = { name: 'Qwen', id: 'qwen', model: 'qwen3.6-plus', modelName: 'Qwen3.6 Plus' };
  const state = ctx({ view: { kind: 'deck', page: 3, range: 'today', scope: 'all' }, who: who({ withData: {} }), expect: { provider, variant: 'local-counts' } });
  const facts = { chart: [], usedChart: [], keys: [provider.modelName] };
  assert.deepEqual(judge({ ...clean(), provider: facts }, state), []);
  const details = over => judge({ ...clean(), provider: { ...facts, ...over } }, state).map(v => v.detail);
  assert.deepEqual(details({ chart: ['Qwen3.6 Plus · Unused'] }), ['Local-count Models chart without a subscription']);
  assert.deepEqual(details({ keys: [] }), ['Local-count Model keys']);
});

test('a model drawn level by level without effort evidence has reached Models, an unused one has not', () => {
  const provider = { name: 'Antigravity', id: 'antigravity', model: 'gemini', modelName: 'Gemini' };
  const state = ctx({ view: { kind: 'deck', page: 3, range: '30d', scope: 0 }, who: who({ withData: { ref: 'member', quota: true, usage: 9300 } }),
    expect: { provider, variant: 'older-session' } });
  const judged = chart => judge({ ...clean(), provider: { chart, usedChart: [], keys: ['Gemini'] } }, state).map(v => v.detail);
  assert.deepEqual(judged(['Gemini · M · ability 40', 'Gemini · H · ability 45']), []);
  for (const chart of [[], ['Gemini · M · Unused · ability 40'], ['Gemini · M · 没用过 · 能力 40']])
    assert.deepEqual(judged(chart), ['Historic Models chart']);
});

test('older Antigravity history is expected unassigned in Destination, with no notice owed there', () => {
  const provider = { name: 'Antigravity', id: 'antigravity', model: 'gemini', modelName: 'Gemini' };
  const state = ctx({ view: { kind: 'deck', page: 2, range: '30d', scope: 0 }, who: who({ withData: { ref: 'member', quota: true, usage: 9300 } }),
    expect: { provider, variant: 'older-session', readerModel: provider.model } });
  const facts = { sessions: [], whereNotice: ['History can’t be linked to an account'] };
  assert.deepEqual(judge({ ...clean(), provider: facts }, state), []);
  assert.deepEqual(judge({ ...clean(), provider: { ...facts, sessions: ['member'] } }, state), [{
    invariant: 'provider-data-visible', detail: 'Destination privacy (older-session history attributed to account): Antigravity has no matching rendered data',
  }]);
  // #2151: Where lists only real session records.
  assert.deepEqual(judge({ ...clean(), provider: { ...facts, whereNotice: [] } }, state), []);
  assert.deepEqual(judge({ ...clean(), provider: { usedChart: [], keys: [] } },
    { ...state, view: { ...state.view, page: 3 } }).map(v => v.detail), ['Historic Models chart', 'Historic Model keys']);
});

test('#3495: older session Usage belongs under All and must never claim an account', () => {
  const provider = SCENARIOS['provider-antigravity-ten-days'].provider;
  const check = (scope, usage, readerModel = provider.model) => judge({ ...clean(), provider: { usage } },
    ctx({ view: { kind: 'deck', page: 1, range: '30d', scope }, who: who({ withData: { ref: 'member', quota: true } }),
      expect: { provider, variant: 'older-session', readerModel } })).map(v => v.detail);
  const unbound = ['usage:30d:unbound:' + provider.source, 9300];
  const account = 'usage:30d:member';
  assert.deepEqual(check(0, []), []);
  assert.deepEqual(check('all', [unbound]), []);
  assert.deepEqual(check('all', []), ['Historic Usage unbound tokens']);
  assert.deepEqual(check('all', [[unbound[0], 9299]]), ['Historic Usage unbound tokens']);
  assert.deepEqual(check('all', [unbound, [account, 9300]]), ['Historic Usage privacy']);
  assert.deepEqual(check(0, [[account + ':' + provider.model, 9300]]), ['Historic Usage privacy']);
  assert.deepEqual(check(0, [], 'other'), ['Antigravity reader model attribution']);
});

// Render the engine-ranked list rather than a hand-built list of display models.
test('provider comparison keeps cache-inclusive ranking and the ninth selected model', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const data = engineProviders()['codex-comparison'].display;
  const now = Date.parse('2026-11-04T12:00:00Z');
  const keys = modelKeys(data, quotaRows(data, now), 'today', now, true);
  assert.deepEqual(keys.map(key => key.model.id), ['gpt-contract-09', ...Array.from({ length: 9 }, (_, i) => 'gpt-contract-0' + i)]);
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  try {
    const chart = modelMap(keys, keys[8], null, false, 'en').html;
    const violations = [];
    const finding = detail => violations.push({ invariant: 'provider-field-regression', detail, scenario: 'provider-codex-comparison', view: { kind: 'deck', page: 3, scope: 'all' } });
    // Every used model has its point, the lit one among them; no model has a line at rest.
    if ((chart.match(/class="used-model( lit-model)?"/g) ?? []).length !== 10) finding('Comparison used positions');
    if ((chart.match(/<g class="lit"/g) ?? []).length !== 1 || chart.includes('<g class="focus">') ||
        !chart.includes('data-role="te-selected-cross"')) finding('Comparison selected model beyond name cap');
    const result = classify(violations, new Set(['provider-codex-comparison']), { full: true });
    assert.deepEqual(result.unexpected, []);
    assert.deepEqual(result.flipped, [], 'remove retired comparison defects');
  } finally { globalThis.document = originalDocument; }
});


test('ZCode saved-login payload keeps the original reading and never makes a failed refresh current', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, readingCurrent } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const fixtures = engineProviders();
  const now = Date.parse('2026-11-04T12:00:00Z');
  const [fresh] = quotaRows(fixtures['zcode-login-fresh'].display, now);
  const [retained] = quotaRows(fixtures['zcode-login-retained'].display, now + 5 * 60_000);
  assert.equal(fresh.account.route, 'api_key_api'); // D692: the saved sign-in returned the Coding Plan account key.
  assert.equal(retained.account.route, fresh.account.route);
  assert.equal(retained.observed, fresh.observed);
  assert.equal(fresh.windows[0].remaining, 60);
  assert.equal(retained.windows[0].remaining, 60);
  assert.equal(readingCurrent(fresh), true);
  assert.equal(readingCurrent(retained), false);
});

test('ZCode sign-in route cases decode without borrowing a reading', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, readingCurrent } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const fixtures = engineProviders();
  const decode = (state, at) => quotaRows(fixtures['zcode-login-' + state].display, Date.parse(at));
  const facts = rows => rows.map(row => [row.account.subscriptionRef, readingCurrent(row), row.windows.map(window => window.remaining)]);
  const first = '0123456789abcdef', second = 'fedcba9876543210';
  for (const state of ['selected-key', 'keyless-leftover']) assert.deepEqual(facts(decode(state, '2026-11-04T12:00:00Z')), [[first, true, [60, 0]]], state);
  assert.ok(decode('expired', '2026-11-04T12:00:00Z').every(row => !readingCurrent(row) && row.windows.length === 0), 'expired');
  assert.deepEqual(facts(decode('expired-after-reading', '2026-11-04T12:10:00Z')), [[first, false, [60, 0]]]);
  // The new account's read hit a provider error: nothing for the user to do, so no place until its first reading (D943).
  assert.deepEqual(facts(decode('switched-unread', '2026-11-04T12:01:00Z')), []);
  assert.deepEqual(facts(decode('switched', '2026-11-04T14:01:00Z')), [[second, true, [80, 0]]]);
});

test('#2512: outside the historic range only the account’s own measured zero may show in Usage, and it must', () => {
  const provider = { name: 'ZCode', id: 'zai', model: 'glm-5.4', modelName: 'GLM-5.4' };
  const check = (usage, { measuredZero = true, scope = 'all' } = {}) => judge({ ...clean(), provider: { usage } },
    ctx({ view: { kind: 'deck', page: 1, range: 'today', scope }, who: who({ withData: { ref: 'member', quota: true, measuredZero } }),
      expect: { provider, variant: 'imported' } })).map(v => v.detail.split(':')[0]);
  const zero = ['usage:today:member', 0];
  assert.deepEqual(check([zero]), []);
  assert.deepEqual(check([]), ['Usage measured zero outside historic range']);
  for (const reading of [['usage:today:member', 9300], ['usage:today:unbound:zcode', 0], ['usage:today:other', 0]])
    assert.deepEqual(check([zero, reading]), ['Usage outside historic range'], String(reading));
  assert.deepEqual(check([zero], { measuredZero: false }), ['Usage outside historic range']);
  assert.deepEqual(check([zero], { scope: 0 }), ['Usage outside historic range']);
  assert.deepEqual(check([], { measuredZero: false }), []);
});

// The engine payloads the browser audit replays: only the imported history's own empty day holds a zero to show.
test('#2512: the ZCode payloads say a measured zero only where nothing of the source is unlinked, and Usage follows', async () => {
  const { engineProviders, PROVIDER_SCENARIOS } = await import('../fidelity/fixtures.mjs');
  const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
  const now = Date.parse('2026-11-04T12:00:00Z'), blank = () => '';
  for (const [fixture, zeroRanges] of [['zcode-imported', ['today']], ['zcode-unbound', []]]) {
    const data = engineProviders()[fixture].display;
    const rows = quotaRows(data, now);
    const { provider } = PROVIDER_SCENARIOS['provider-' + fixture];
    for (const range of ['today', '7d', '30d']) {
      const zero = zeroRanges.includes(range);
      assert.equal(providerWithData(data, provider, range).measuredZero, zero, fixture + ' ' + range);
      const { top } = usageHTML(data, rows, rows, undefined, [], now, now, range, 'en', blank, blank, blank);
      assert.equal(top.includes(`data-reading="usage:${range}:${rows[0].id}"`), zero, fixture + ' ' + range);
    }
  }
});

// Run the field contracts through the actual renderers even on hosts without WebKit.
for (const [scenario, fixture, variant, model] of [
  ['provider-zcode-imported', 'zcode-imported', 'imported', 'glm-5.4'],
  ['provider-antigravity-ten-days', 'antigravity-ten-days', 'older-session', 'gemini-4-hydrogen-tiered-high'],
]) {
  test('historic provider fields: ' + fixture, async () => {
    const { engineProviders } = await import('../fidelity/fixtures.mjs');
    const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
    const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
    const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
    const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
    const data = engineProviders()[fixture].display;
    const now = Date.parse('2026-11-04T12:00:00Z');
    const rows = quotaRows(data, now), selected = rows[0];
    const appearance = { locale: 'en', showProjectNames: true };
    const blank = () => '';
    const usage = (range, keys) => usageHTML(data, rows, rows, selected, keys, now, now, range, 'en', blank, blank, blank).top;
    const before = usage('7d', []);
    assert.ok(!before.includes('data-reading-value="9300"'));
    const violations = [];
    const scope = 0;
    const finding = (page, detail) => violations.push({ invariant: 'provider-field-regression', scenario, detail, view: { kind: 'deck', page, scope, range: '30d' } });
    const keys = modelKeys(data, rows, '30d', now, false);
    const renderedUsage = usage('30d', keys);
    if (variant === 'older-session' && engineProviders()[fixture].readerModel !== model) finding(1, 'Antigravity reader model attribution');
    const explicitImport = variant === 'imported' && !!data.history.usage.recent30d.bindings;
    if (explicitImport) {
      assert.doesNotMatch(renderedUsage, /data-reading-value="9300"/);
      assert.match(renderedUsage, /can’t be linked to an account/);
      const allKeys = modelKeys(data, rows, '30d', now, true);
      const allUsage = usageHTML(data, rows, rows, undefined, allKeys, now, now, '30d', 'en', blank, blank, blank).top;
      assert.match(allUsage, /usage:30d:unbound:zcode/);
      assert.match(allUsage, /data-reading-value="9300"/);
      assert.ok(allKeys.some(key => key.model.id === model));
    } else if (!renderedUsage.includes('usage:30d:' + selected.id + ':' + model) || !renderedUsage.includes('data-reading-value="9300"')) finding(1, 'Historic Usage model and tokens');
    const where = whereHTML(data, rows, rows, selected, '30d', appearance, now, now, blank).top;
    assert.ok(!where.includes('data-reading-owner="' + selected.id + '"'), 'history is not attributed to the verified account');
    if (variant === 'imported' && !/unattributed|can.t be linked to an account/i.test(where)) finding(2, 'Imported Destination attribution notice');
    if (keys.some(key => key.model.id === model) === explicitImport) finding(3, 'Historic Model keys');
    const originalDocument = globalThis.document;
    globalThis.document = { createElement: () => ({ getContext: () => null }) };
    try {
      const chart = modelMap(keys, keys[0], null, false, 'en').html;
      const name = data.details.publication.models[0].name;
      if (chart.includes(name + ' · ') === explicitImport) finding(3, 'Historic Models chart');
    } finally { globalThis.document = originalDocument; }
    const known = KNOWN.filter(entry => !entry.scopes || entry.scopes.includes(scope));
    const result = classify(violations, new Set([scenario]), { full: true, known });
    assert.deepEqual(result.unexpected, []);
    assert.deepEqual(result.flipped, [], 'remove retired historic provider defects');
  });
}

test('GLM five-hour period has the compact duration label', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { windowRow } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
  const now = Date.parse('2026-11-04T12:00:00Z');
  const [row] = quotaRows(engineProviders()['zcode-quota-only'].display, now);
  const c = { appearance: { locale: 'zh-CN' }, local: value => value.zh, tapeOffset: 0, since: () => '', text: () => '', glance: false };
  const rendered = windowRow(c, row.windows[0], row, now);
  const scenario = 'provider-zcode-production-quota-only';
  const violations = rendered.includes('>5 小时<') ? [] : [{ invariant: 'provider-field-regression', scenario, detail: 'GLM five-hour window label', view: { kind: 'deck', page: 0, scope: 0 } }];
  const result = classify(violations, new Set([scenario]), { full: true });
  assert.deepEqual(result.unexpected, []);
  assert.deepEqual(result.flipped, [], 'remove the retired GLM duration-label defect');
});


for (const [scenario, spec] of Object.entries(SCENARIOS).filter(([, spec]) => spec.variant === 'local-counts')) {
  test('local count reader surfaces: ' + spec.provider.id, async () => {
    const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
    const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
    const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
    const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
    const data = spec.mut(), now = Date.parse('2026-11-04T12:00:00Z');
    const rows = quotaRows(data, now), selected = rows[0];
    const keys = modelKeys(data, rows, '30d', now, !selected);
    const blank = () => '';
    const violations = [];
    const finding = (kind, page, detail) => violations.push({ invariant: 'provider-field-regression', scenario, detail, view: { kind, page, scope: selected ? 0 : 'all' } });
    const usage = usageHTML(data, rows, rows, selected, keys, now, now, '30d', 'en', blank, blank, blank).top;
    if (!usage.includes('data-reading-value="9300"')) finding('deck', 1, 'Local-count Usage model and tokens');
    const where = whereHTML(data, rows, rows, selected, '30d', { locale: 'en', showProjectNames: true }, now, now, blank).top;
    if (!/unattributed|can.t be linked to an account/i.test(where)) finding('deck', 2, 'Local-count Destination attribution notice');
    if (!keys.some(key => key.model.id === spec.provider.model)) finding('deck', 3, 'Local-count Model keys');
    if (rows.length) {
      const originalDocument = globalThis.document;
      globalThis.document = { createElement: () => ({ getContext: () => null }) };
      try {
        const chart = modelMap(keys, keys[0], null, false, 'en').html;
        if (!chart.includes(spec.provider.modelName + ' · ')) finding('deck', 3, 'Local-count Models chart');
      } finally { globalThis.document = originalDocument; }
    } else {
      // The page, not the chart function, decides: with no subscription it is the Quota page's block (#1863).
      const { createModelsPage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/models.js');
      const c = { glance: false, detected: [], appearance: { locale: 'en' }, text: key => key, local: value => value.en,
        pages: { list: [{ render: () => ({ lower: 'quota-block' }) }] } };
      const view = createModelsPage().render(c, { rows, selected, models: keys, chartModels: keys, modelKey: keys[0],
        appearance: c.appearance, model: { data } });
      assert.deepEqual([view.top, view.lower], ['', 'quota-block']);
    }
    assert.equal(rows.length === 0, spec.provider.id === 'qwen');
    const result = classify(violations, new Set([scenario]), { full: true });
    assert.deepEqual(result.unexpected, []);
    assert.deepEqual(result.flipped, [], 'remove retired local-count defects');
  });
}

for (const [scenario, fixture] of [['provider-codex-bound', 'codex-bound'], ['provider-codex-astra', 'codex-astra'], ['provider-codex-sol', 'codex-sol']]) {
  test('GPT compact name in the actual Usage row and model key: ' + fixture, async () => {
    const { engineProviders } = await import('../fidelity/fixtures.mjs');
    const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
    const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
    const { paintKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/controls.js');
    const { modelName, shortModelName } = SCENARIOS[scenario].provider;
    const data = engineProviders()[fixture].display, now = Date.parse('2026-11-04T12:00:00Z');
    const rows = quotaRows(data, now), selected = rows[0];
    const keys = modelKeys(data, rows, 'today', now, false);
    assert.ok(keys.length > 0);
    const blank = () => '';
    const usage = usageHTML(data, rows, rows, selected, keys, now, now, 'today', 'en', blank, blank, blank).top;
    const attributes = new Map();
    const button = { setAttribute(name, value) { attributes.set(name, value); }, removeAttribute(name) { attributes.delete(name); } };
    const legends = new Map();
    const originalDocument = globalThis.document;
    globalThis.document = { createElement: () => ({ getContext: () => null }) };
    try {
      paintKeys({ appearance: { locale: 'en' }, root: { querySelector: () => ({ style: { setProperty() {} } }) },
        buttons: () => [], subKeys: [], modelButtons: [button], models: keys, rows, modelID: keys[0].model.id,
        range: 'today', scope: selected.id, legends, text: blank }, selected, false, rows, []);
    } finally { globalThis.document = originalDocument; }
    const violations = [];
    const finding = detail => violations.push({ invariant: 'provider-name-fits', scenario, detail, view: { kind: 'deck', page: 1, scope: 0 } });
    if (!usage.includes('title="' + modelName + '"') || !usage.includes('>' + shortModelName + '<')) finding('Usage model name');
    if (button.title !== modelName || legends.get(button)?.text?.replace(/\s+/g, ' ') !== shortModelName) finding('Model key name');
    assert.ok(usage.includes('aria-label="' + modelName + '"'));
    assert.equal(attributes.get('aria-label'), modelName + ' · High · Recommended');
    const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
    const where = whereHTML(data, rows, rows, selected, 'today', { locale: 'en', showProjectNames: true }, now, now, blank).top;
    assert.ok(where.includes('title="' + modelName + '" aria-label="' + modelName + '">' + shortModelName + '<'));
    const result = classify(violations, new Set([scenario]), { full: true });
    assert.deepEqual(result.unexpected, []);
    assert.deepEqual(result.flipped, [], 'remove retired short-name defects');
  });
}

// Replay the Go mixed-account classification through the TE rendering path.
test('mixed Codex accounts preserve current and retained quota independently', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, readingCurrent } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { quotaRowsHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
  const data = engineProviders()['codex-mixed-accounts'].display;
  const now = Date.parse('2026-11-04T12:00:00Z');
  const rows = quotaRows(data, now);
  assert.equal(rows.length, 2);
  const [current, retained] = rows;
  assert.equal(current.row.state, 'stale');
  assert.equal(current.account.valueState, 'current');
  assert.equal(retained.account.valueState, 'retained');
  const c = { appearance: { locale: 'en' }, range: 'today', shortTime: () => '', rows, local: value => value.en, tapeOffset: 0, since: () => '', text: () => '', glance: false };
  const html = quotaRowsHTML(c, undefined, rows, now, true);
  assert.match(html, /data-reading-value="75"/);
  assert.match(html, /data-remaining="35"/);
  assert.doesNotMatch(html, /data-reading-value="35"/);
  assert.equal(readingCurrent(current), true);
  assert.equal(readingCurrent(retained), false);
  assert.match(quotaRowsHTML(c, current, rows, now, true), /data-reading-value="75"/);
  const legacy = structuredClone(data);
  for (const account of legacy.projection.rows[0].accounts) delete account.quotaDisplay;
  const legacyRows = quotaRows(legacy, now);
  assert.equal(legacyRows[0].windows[0].remaining, 75);
  assert.equal(legacyRows[1].windows[0].remaining, 35);
  assert.equal(readingCurrent(legacyRows[0]), false, 'legacy values are displayed without a current quota verdict');
  const retainedExpiry = Date.parse(retained.windows[0].wire.displayUntil);
  const afterRetained = quotaRows(data, retainedExpiry);
  assert.equal(afterRetained[0].windows[0].remaining, 75);
  assert.equal(afterRetained.length, 1, 'after a failed read the place goes with its last valid reading (D943)');
  assert.match(quotaRowsHTML({ ...c, rows: afterRetained }, undefined, afterRetained, retainedExpiry, true), /data-reading-value="75"/);
  const staleAt = Date.parse(current.account.quotaDisplay.find(entry => entry.state === 'stale').from);
  const aged = quotaRows(data, staleAt);
  assert.equal(aged[0].stale, true);
  assert.equal(readingCurrent(aged[0]), false);
  const agedHTML = quotaRowsHTML({ ...c, rows: aged }, undefined, aged, staleAt, true);
  assert.match(agedHTML, /data-remaining="75"/);
  assert.doesNotMatch(agedHTML, /data-reading-value="75"/);
  const expiry = Date.parse(current.windows[0].wire.displayUntil);
  const expired = quotaRows(data, expiry);
  assert.equal(expired[0].windows[0].remaining, null);
  assert.equal(expired.length, 1);
  assert.doesNotMatch(quotaRowsHTML({ ...c, rows: expired }, undefined, expired, expiry, true), /data-remaining=/);
});

test('shared short GPT names retain family, version, and required snapshot dates', async () => {
  const { shortModelName } = await import('../../../cockpit/shared/runtime/model-display.js');
  for (const [full, compact] of [
    ['GPT-6.1 Terra', 'Terra 6.1'], ['GPT-6.2 Sol', 'Sol 6.2'], ['GPT-6.3 Astra', 'Astra 6.3'],
    ['GPT-6 Luna', 'Luna 6'], ['GPT-5.5', 'GPT-5.5'], ['GLM-5.3-Flash', 'GLM-5.3-Flash'],
    ['GPT-5.5 Pro', 'GPT-5.5 Pro'], ['GPT-5 Mini', 'GPT-5 Mini'], ['GPT-5 nano', 'GPT-5 nano'],
  ]) assert.equal(shortModelName(full, [full]), compact);
  const snapshot = 'GPT-6 Luna 1104';
  assert.equal(shortModelName(snapshot, [snapshot, 'GPT-6.2 Sol']), 'Luna 6');
  assert.equal(shortModelName(snapshot, [snapshot, 'GPT-6 Luna']), 'Luna 6 1104');
});

// Both sessions count toward the source-wide model totals. Only the explicitly
// bound session may appear under the verified account in Destination.
test('mixed ZCode reader sessions retain usage without attributing the unbound session', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
  const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const data = engineProviders()['zcode-mixed'].display;
  const now = Date.parse('2026-11-04T12:00:00Z');
  const rows = quotaRows(data, now), selected = rows[0];
  const blank = () => '';
  for (const range of ['today', '7d', '30d']) {
    const keys = modelKeys(data, rows, range, now, false);
    assert.ok(keys.some(key => key.model.id === 'glm-5.4'));
    const originalDocument = globalThis.document;
    globalThis.document = { createElement: () => ({ getContext: () => null }) };
    try {
      assert.ok(modelMap(keys, keys[0], null, false, 'en').html.includes('GLM-5.4 · '));
    } finally { globalThis.document = originalDocument; }
    const usage = usageHTML(data, rows, rows, selected, keys, now, now, range, 'en', blank, blank, blank).top;
    assert.ok(usage.includes(`usage:${range}:${selected.id}:glm-5.4`));
    assert.ok(usage.includes('data-reading-value="9300"'));
    const allKeys = modelKeys(data, rows, range, now, true);
    const allUsage = usageHTML(data, rows, rows, undefined, allKeys, now, now, range, 'en', blank, blank, blank).top;
    assert.ok(allUsage.includes(`usage:${range}:unbound:zcode`));
    assert.ok(allUsage.includes('data-reading-value="9300"'));
    const destination = whereHTML(data, rows, rows, selected, range, { locale: 'en', showProjectNames: true }, now, now, blank).top;
    assert.ok(destination.includes(`where:${range}:1234567890abcdef`));
    assert.ok(!destination.includes('1234567890abcdee'));
    assert.equal((destination.match(/data-reading-owner=/g) ?? []).length, 1);
  }
});

// A published model nobody used may be offered to the selected account. A model the account is shown as having used may not.
test('unbound Codex usage is not on the account’s Models page, while its unused catalogue model may be', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const provider = SCENARIOS['provider-codex-unbound'].provider;
  const now = Date.parse('2026-11-04T12:00:00Z');
  const judged = fixture => {
    const data = engineProviders()[fixture].display;
    const keys = modelKeys(data, quotaRows(data, now), 'today', now, false, true, true);
    const originalDocument = globalThis.document;
    globalThis.document = { createElement: () => ({ getContext: () => null }) };
    let chart;
    try { chart = modelMap(keys, keys[0], null, false, 'en').html; } finally { globalThis.document = originalDocument; }
    const facts = {
      keys: keys.map(key => key.model.name),
      chart: [...chart.matchAll(/<title>([^<]* · [^<]*)<\/title>/g)].map(match => match[1]),
      chartSummary: chart.match(/aria-label="([^"]*)"/)[1],
      usedMarks: (chart.match(/<circle[^>]*class="(?:current|used-model)"/g) ?? []).length,
    };
    assert.ok(facts.keys.includes(provider.modelName) && facts.chart.length, fixture + ' draws the model');
    return judge({ ...clean(), provider: facts }, ctx({ view: { kind: 'deck', page: 3, range: 'today', scope: 0 },
      who: who({ withData: { ref: 'member', quota: true, usage: 0, unbound: 9300, explicitBinding: true } }), expect: { provider, variant: 'unbound' } }));
  };
  assert.deepEqual(judged('codex-unbound'), []);
  // The same check on the bound reading, where the account has used the model, still reports it.
  assert.deepEqual(judged('codex-bound').map(violation => violation.detail), ['Models privacy: Codex has no matching rendered data']);
});

// Missing and provisional recommendations come from the publication producer.
// A missing recommendation cannot gain a star; a provisional tier retains its
// flag and remains visible within its own model's ladder.
test('comparison rosters only infer unused models from complete rankings', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const data = engineProviders()['codex-comparison'].display;
  const now = Date.parse('2026-11-04T12:00:00Z');
  const rows = quotaRows(data, now);
  const ref = rows[0].id;
  const idle = { ...data.details.publishedModels[0], id: 'fixture-unused' };
  data.details.publishedModels.push(idle);
  data.details.subscriptions[0].reportedModels = data.details.publishedModels.map(model => model.id);

  for (const [all, scope] of [[true, 'all'], [false, ref]]) {
    const comparisons = data.details.effortComparisons;
    const ranked = comparisons.today.find(entry => entry.scope === scope);
    const original = ranked.models;
    for (const showAll of [false, true]) {
      const keys = () => modelKeys(data, rows, 'today', now, all, true, true, showAll);
      assert.deepEqual(keys().filter(key => key.unused).map(key => key.model.id), [idle.id]);

      ranked.models = original.slice(0, 1);
      ranked.otherModels = original.length - 1;
      assert.deepEqual(keys().map(key => [key.model.id, !!key.unused]), [[original[0].model, false]]);
      ranked.models = original;
      ranked.otherModels = 0;

      comparisons.truncated = true;
      assert.equal(keys().length, original.length);
      assert.ok(keys().every(key => !key.unused));
      comparisons.truncated = false;
    }
  }
});

test('comparison roster preserves missing and provisional recommendations', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { modelMap } = await import('../../../cockpit/.tmp/compiled/src/skins/te/models.js');
  const data = engineProviders()['codex-comparison'].display;
  const now = Date.parse('2026-11-04T12:00:00Z');
  const keys = modelKeys(data, quotaRows(data, now), 'today', now, true);
  const missing = keys.find(key => key.model.id === 'gpt-contract-05');
  const provisional = keys.find(key => key.model.id === 'gpt-contract-06');
  assert.ok(missing && provisional);
  assert.equal(missing.model.recommended, '');
  assert.ok(missing.model.efforts.every(effort => !effort.star));
  const star = provisional.model.efforts.find(effort => effort.star);
  assert.equal(star?.effort, provisional.model.recommended);
  assert.equal(star.provisional, true);
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  try {
    // The tier marks are the unfolded ladder's (#2098): the entry view shows one point a model.
    const unfolded = (all, chosen) => modelMap(all, chosen, null, false, 'en', undefined, false, { unfolded: true }).html;
    assert.ok(!unfolded(keys, missing).includes('data-role="te-recommended-point"'));
    assert.ok(unfolded([provisional], provisional).includes('data-role="te-recommended-point"'));
  } finally { globalThis.document = originalDocument; }
});
