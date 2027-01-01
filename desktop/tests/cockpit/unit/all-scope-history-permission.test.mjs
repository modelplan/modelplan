// SPDX-License-Identifier: MIT
// #2709: All claims no zero while a tool waits for local history permission, and the sentence that asks has a way to Settings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
const { createModelsPage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/models.js');

const now = new Date(2026, 11, 22, 12).getTime();
const member = (id, name) => ({ id: id + '-account', account: { subscriptionRef: id + '-account', plan: {} },
  row: { id, name: { en: name, zh: name } }, consent: false });
const rows = [member('codex', 'Codex'), member('claude', 'Claude Code')];
const reply = waiting => ({ projection: { rows: [] }, subscriptions: [], history: { coverage: 'unavailable',
  providerHistory: waiting.map(tool => ({ tool, availability: 'consent_required' })) } });
const none = () => '';
const where = (data, locale, selected, detected) =>
  whereHTML(data, rows, rows, selected, 'today', { locale }, now, now, none, detected);
const usage = (data, locale, selected, shown = rows) =>
  usageHTML(data, rows, shown, selected, [], now, now, 'today', locale, none, none, none);
const models = (data, locale, selected) => createModelsPage().render({ screenPage: 3, detected: [], local: name => name.en, text: key => key },
  { model: { data }, appearance: { locale }, rows, selected, models: [], preview: null });

for (const [locale, one, two] of [
  ['en', 'Allow history: Codex', 'Allow history: Codex, Claude Code'],
  ['zh-CN', '历史待授权：Codex', '历史待授权：Codex、Claude Code'],
]) {
  test(`All names the waiting tool and claims no zero (${locale})`, () => {
    const data = reply(['codex']);
    const page = where(data, locale);
    assert.ok(page.top.includes(one));
    assert.ok(page.lower.includes(one));
    assert.doesNotMatch(page.top + page.lower, /No sessions recorded|No projects recorded|0 sessions|没有会话记录|没有项目记录|0 个会话/);
    const used = usage(data, locale);
    assert.ok(used.lower.includes(locale === 'en' ? 'Needs your permission' : '还没允许读取'));
    assert.doesNotMatch(used.lower, /No recorded usage|没有用量记录/);
    assert.match(used.top, locale === 'en' ? /Waiting for consent/ : /等你同意/);
    assert.ok(models(data, locale).top.includes(one));
    assert.ok(where(reply(['codex', 'claude']), locale).top.includes(two));
    // Two names or more carry their number for a line that cannot hold them; one name is never replaced.
    assert.ok(where(reply(['codex', 'claude']), locale).top.includes(`data-compact="${locale === 'en' ? 'Allow history: 2 tools' : '历史待授权：2 个工具'}"`));
    assert.ok(!page.top.includes('data-compact'));
  });
}

test('a pending detected tool is named too, and nothing waiting keeps the empty sentences', () => {
  const pending = [{ id: 'antigravity', name: 'Antigravity', detected: true, historyConsentPending: true }];
  assert.match(where(reply([]), 'en', undefined, pending).top, /Allow history: Antigravity/);
  const clear = where(reply([]), 'en');
  assert.match(clear.top, /No sessions recorded/);
  assert.match(clear.lower, /Today · 0 sessions/);
  assert.match(usage(reply([]), 'en').lower, /No recorded usage/);
});

test('a waiting tool on another page is named beside the other figures', () => {
  const day = new Date(now).toISOString();
  const data = reply(['claude']);
  data.subscriptions = [{ subscriptionRef: 'codex-account' }];
  data.history = { ...data.history, coverage: 'local-history',
    subscriptions: [{ subscriptionRef: 'codex-account', sources: [{ source: 'codex' }] }],
    daily: [], hourly: [{ at: day, source: 'codex', observedOutputTokens: 5 }] };
  const first = usage(data, 'en', undefined, [rows[0]]);
  // Under the chart, not in the rows: those scroll, and nothing says so.
  assert.match(first.lower, /data-foot>[\s\S]*data-role="te-usage-waiting"[^]*Allow history: Claude Code/);
  assert.doesNotMatch(first.top, /Allow history/);
  const both = usage(data, 'en');
  assert.doesNotMatch(both.lower, /te-usage-waiting|data-foot/, 'its own row says that it waits');
});

test('"Allow local history in Settings" carries the key that goes to Settings, on Usage and Models', () => {
  for (const [locale, label] of [['en', 'Subscriptions'], ['zh-CN', '订阅管理']]) {
    const key = new RegExp(`<button[^>]*data-act="subscriptions">${label}</button>`);
    assert.match(usage(reply(['codex']), locale, rows[0]).lower, key);
    assert.match(models(reply(['codex']), locale, rows[0]).top, key);
    assert.doesNotMatch(usage(reply(['codex']), locale).lower, key);
  }
});

test('All Models keeps naming the waiting tool beside other tools\' models', () => {
  const tier = { effort: 'max', label: 'Max', ability: 90, cost: 1, time: null };
  const key = efforts => ({ model: { id: 'alpha', name: 'Alpha', efforts, recommended: 'max' }, current: null, base: null });
  const c = { screenPage: 3, detected: [], models: [], chartModels: [], local: name => name.en, text: word => word, appearance: { locale: 'en' } };
  const render = (waiting, shown, drawn = shown) => createModelsPage().render(c, { model: { data: reply(waiting) },
    appearance: { locale: 'en' }, rows, models: shown, chartModels: drawn, modelKey: shown[0], preview: null }).top;
  const notice = /data-role="te-map-waiting"[^>]*><span[^>]*>Allow history: Claude Code</;
  const charted = render(['claude'], [key([tier])]);
  assert.match(charted, /<svg/);
  assert.match(charted, notice);
  // A model with no published tier leaves the map empty; the tool is still named.
  assert.match(render(['claude'], [key([])]), notice);
  // Only unused models to draw: their chart stays.
  const unused = render(['claude'], [], [{ ...key([tier]), unused: true }]);
  assert.match(unused, /<svg/);
  assert.match(unused, notice);
  assert.doesNotMatch(render([], [key([tier])]), /te-map-waiting/);
});

// #2098 meets #2709: the Models comparison draws what is offered, also before any model was used.
test('the Models comparison keeps the permission offer, and in All says nothing was unused while a tool waits', () => {
  const tier = { effort: 'max', label: 'Max', ability: 90, cost: 1, time: null };
  const ring = { model: { id: 'alpha', name: 'Alpha', efforts: [tier], recommended: 'max' }, current: null, base: null, unused: true };
  const render = (waiting, selected) => {
    const data = reply(waiting);
    // Both tools' history was read: without it a tool's models are of unknown use, waiting or not (#3217).
    data.history = { ...data.history, coverage: 'local-history',
      subscriptions: rows.map(row => ({ subscriptionRef: row.id, sources: [] })) };
    const c = { screenPage: 3, detected: [], range: '30d', showAllModels: false, local: name => name.en, text: word => word,
      appearance: { locale: 'en' }, preview: null };
    const page = createModelsPage().render(c, { model: { data }, appearance: { locale: 'en' }, rows, selected,
      models: [], chartModels: [ring], preview: null, now });
    return { ...page, title: page.header('') };
  };
  // The selected tool waits: the offer stands in the chart's place, with nothing compared under it.
  const offered = render(['codex'], rows[0]);
  assert.match(offered.top, /data-act="subscriptions"/);
  assert.equal(offered.lower, '');
  assert.doesNotMatch(offered.title, /te-entry-note/);
  // All with another tool waiting: the comparison, the waiting tool's name, and no "not used: <range>".
  const waiting = render(['claude']);
  assert.match(waiting.top, /<svg[\s\S]*data-role="te-map-waiting"/);
  assert.match(waiting.lower, /data-role="te-verdict"/);
  assert.doesNotMatch(waiting.title, /not used/);
  assert.match(render([]).title, /not used: 30d/);
});
