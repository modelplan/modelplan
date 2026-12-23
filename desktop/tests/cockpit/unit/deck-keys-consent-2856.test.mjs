// SPDX-License-Identifier: MIT
// #2856: before a read is allowed, no Deck model key shows a model name. Default-on Codex history is read with no recorded
// grant, which the engine reports as consent `implicit`. The replies below keep the shape of a real one from such a profile.
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const { modelKeys, quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { paintKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/controls.js');

const now = Date.parse('2026-12-13T12:00:00Z'), at = '2026-12-13T11:59:00Z';
const logged = 'gpt-5.5';
const unlisted = { model: 'unknown', modelDisplay: logged, effort: 'high', lastObservedAt: at };

const toolRow = (id, consent, account) => ({ id, name: { en: id, zh: id }, surfaces: account ? ['dock', 'menu', 'settings'] : ['menu', 'settings'],
  consent, state: consent === 'unset' || consent === 'denied' ? 'needs_consent' : account ? 'fresh' : 'empty', reason: { code: 'ok' }, expiresAt: null,
  accounts: account ? [account] : [] });
const account = (subscriptionRef = null) => ({ route: 'local_log', subscriptionRef, plan: { id: 'plus' }, valueState: 'current', observedAt: at,
  windows: [], quotaDisplay: [{ state: 'normal', available: true, readingUsable: true, order: '', cells: [], windows: [] }] });

/** The engine's reply to a profile whose only evidence is a Codex log: an unbound session and its tokens. */
const reply = (...rows) => ({
  projection: { rows }, subscriptions: [],
  details: { sessions: [{ ...unlisted, sessionRef: 's1', source: 'codex', subscriptionRef: null, state: 'idle' }] },
  history: { coverage: 'local-history', subscriptions: [], usage: { measure: 'total-tokens', today: { sessions: [], subscriptionProjects: [],
    bindings: [{ source: 'codex', subscriptionRef: null, state: 'unbound', tokens: { total: 1500 } }], unboundModels: [{ ...unlisted, tokens: 1500 }] } } },
});

const model = (id, developerId) => ({ id, name: id, developerId, recommended: 'medium',
  efforts: ['low', 'medium', 'high'].map((effort, index) => ({ effort, label: effort, ability: 40 + index, cost: 1, time: 20, star: effort === 'medium' })) });
const withCatalogue = data => {
  const models = [model('gpt-5.5', 'openai'), model('gpt-idle', 'openai'), model('claude-used', 'anthropic'), model('claude-idle', 'anthropic')];
  for (const seen of [...data.details.sessions, ...data.history.usage.today.unboundModels]) Object.assign(seen, { model: logged, modelDisplay: undefined });
  Object.assign(data.details, { publication: { publicationId: 'p', models }, publishedModels: models, subscriptions: [] });
  return data;
};

const names = (data, { scope, unused = false, showAll = false } = {}) => {
  const rows = quotaRows(data, now);
  return modelKeys(data, scope ? rows.filter(row => row.id === scope) : rows, 'today', now, !scope, true, unused, showAll).map(key => key.model.name);
};

const button = () => {
  const attributes = new Map();
  return { dataset: {}, disabled: false, title: '', innerHTML: '',
    setAttribute: (name, value) => attributes.set(name, String(value)), getAttribute: name => attributes.get(name) ?? null, removeAttribute: name => attributes.delete(name) };
};
/** One Deck across deliveries. `legends` is what the page sends the native shell to print. */
function deck() {
  const modelButtons = Array.from({ length: 4 }, button);
  const c = { appearance: { locale: 'en' }, modelButtons, subKeys: [], range: 'today', modelID: '', more: false, scope: 'all',
    legends: new Map(), root: { querySelector: () => ({ style: { setProperty() {} } }) }, buttons: () => [], text: name => name };
  return data => {
    c.rows = quotaRows(data, now);
    c.models = modelKeys(data, c.rows, 'today', now, true);
    paintKeys(c, undefined, false, [], []);
    return { web: modelButtons.map(entry => [entry.innerHTML, entry.title, entry.getAttribute('aria-label')].join(' ')).join('\n'),
      native: JSON.stringify([...c.legends.values()]), printed: modelButtons.filter(entry => c.legends.has(entry)).length };
  };
}

for (const [name, codex] of [
  ['a log without quota', toolRow('codex', 'implicit')],
  ['a log with quota, so the tool has its own Deck row', toolRow('codex', 'implicit', account())],
]) {
  test(`#2856 a new profile with no grant prints no model name on the web or native keys: ${name}`, () => {
    const { web, native, printed } = deck()(reply(codex));
    assert.ok(!web.includes(logged), web);
    assert.ok(!native.includes(logged), native);
    assert.equal(printed, 0);
  });

  test(`#2856 the keys show the model once the read is allowed: ${name}`, () => {
    const paint = deck();
    paint(reply(codex));
    const { web, native, printed } = paint(reply({ ...codex, consent: 'allowed' }));
    assert.ok(web.includes(logged) && native.includes(logged));
    assert.equal(printed, 1);
  });
}

test('#2856 a revoke after an allow empties the keys', () => {
  const paint = deck();
  assert.equal(paint(reply(toolRow('codex', 'allowed', account()))).printed, 1);
  // The history of a later or late delivery can still carry the session; the row already says denied.
  const { web, native, printed } = paint(reply(toolRow('codex', 'denied')));
  assert.ok(!web.includes(logged) && !native.includes(logged));
  assert.equal(printed, 0);
});

for (const [name, rows] of [['waiting for consent', [toolRow('codex', 'unset')]], ['refused', [toolRow('codex', 'denied')]], ['without a row', []],
  ['allowed under an outdated consent text', [{ ...toolRow('codex', 'allowed'), state: 'needs_consent' }]]]) {
  test(`#2856 a tool ${name} names no model`, () => assert.deepEqual(names(reply(...rows)), []));
}

test('#2856 neither catalogue models nor "Show all models" name a model before a read is allowed', () => {
  const ref = 'aaaaaaaaaaaaaaaa', at = consent => {
    const data = withCatalogue(reply(toolRow('codex', consent, account(ref))));
    data.subscriptions = [{ subscriptionRef: ref }];
    return data;
  };
  for (const scope of [undefined, ref]) for (const showAll of [false, true])
    assert.deepEqual(names(at('implicit'), { scope, unused: true, showAll }), [], `${scope} ${showAll}`);
  assert.deepEqual(names(at('allowed'), { unused: true }), ['gpt-5.5', 'gpt-idle']);
  assert.equal(names(at('allowed'), { unused: true, showAll: true }).length, 4);
});

test('#2856 allowing one tool names its models and not those of a tool still without a grant', () => {
  const ref = 'aaaaaaaaaaaaaaaa', other = 'bbbbbbbbbbbbbbbb';
  const mixed = codex => {
    const data = withCatalogue(reply(toolRow('codex', codex, account(ref)), toolRow('claude', 'allowed', account(other))));
    data.subscriptions = [{ subscriptionRef: ref }, { subscriptionRef: other }];
    data.details.sessions.push({ sessionRef: 's2', source: 'claude-code', subscriptionRef: null, model: 'claude-used', effort: 'high', lastObservedAt: at, state: 'idle' });
    data.details.sessions.push({ sessionRef: 's3', source: 'codex', subscriptionRef: ref, model: 'gpt-idle', effort: 'high', lastObservedAt: at, state: 'idle' });
    // The engine's unbound list names no source.
    data.history.usage.today.unboundModels.push({ model: 'claude-used', effort: 'high', lastObservedAt: at, tokens: 900 });
    return data;
  };
  assert.deepEqual(names(mixed('implicit')), ['claude-used']);
  assert.deepEqual(names(mixed('implicit'), { scope: ref, unused: true }), []);
  assert.deepEqual(names(mixed('implicit'), { unused: true }), ['claude-used', 'claude-idle']);
  assert.deepEqual(names(mixed('allowed')).sort(), ['claude-used', 'gpt-5.5', 'gpt-idle']);
});
