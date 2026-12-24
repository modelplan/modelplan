// SPDX-License-Identifier: MIT
// #2991: Quota, Usage and Settings name one local usage state: read and empty, not counted, not offered or not allowed yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');
const { teUsageWords } = await import('../../../cockpit/.tmp/compiled/src/strings/te/usage.js');

const now = Date.parse('2026-12-18T12:00:00Z');
const row = { id: 'fixture', account: { subscriptionRef: 'fixture', plan: {} }, consent: false,
  row: { id: 'grok', name: { en: 'Grok Build', zh: 'Grok Build' } } };
const none = () => '';
const data = availability => ({ subscriptions: [], history: { coverage: 'local-history', subscriptions: [], daily: [], hourly: [],
  providerHistory: availability ? [{ tool: 'grok', availability }] : [] } });
const home = (availability, locale, currentDay = true) => renderHomeUsage({ tapeHome: null, range: '30d', appearance: { locale },
  model: { data: data(availability) }, rows: [row], models: [], text: key => key }, currentDay, now).column(row);
const page = (availability, locale, selected) => usageHTML(data(availability), [row], [row], selected, [], now, now, '30d', locale, none, none, none);
const lines = markup => [...markup.matchAll(/<small[^>]*>([^<]*)<\/small>/g)].map(match => match[1]);

const states = {
  en: { consent_required: ['Not allowed yet', 'See Settings'], empty: ['No record', 'Read, empty'],
    not_counted: ['Not counted', 'Has records'], not_offered: ['No record', 'Not reported'] },
  'zh-CN': { consent_required: ['还没允许', '在设置里允许'], empty: ['没有记录', '已读取，为空'],
    not_counted: ['未计入', '本机有记录'], not_offered: ['没有记录', '这家不给用量'] },
};
for (const [locale, table] of Object.entries(states)) {
  test(`the quota column tells the states apart (${locale})`, () => {
    for (const [state, expected] of Object.entries(table)) assert.deepEqual(lines(home(state, locale)), expected, state);
  });
  test(`the Usage page says the same, with a whole sentence for one tool (${locale})`, () => {
    const words = teUsageWords[locale];
    const waiting = page('consent_required', locale);
    assert.ok(waiting.top.includes(words.waiting));
    for (const [state, sentence] of [['empty', words.historyEmpty], ['not_counted', words.historyNotCounted], ['not_offered', words.historyNotOffered]]) {
      assert.ok(page(state, locale).top.includes(`title="${sentence}">${table[state][0]}<`), state);
      assert.ok(home(state, locale).includes(`title="${sentence}"`), state);
      assert.ok(page(state, locale, row).lower.includes(sentence), state);
      assert.ok(!page(state, locale, row).lower.includes(words.empty), state);
    }
  });
}

test('midnight keeps the state, and a tool without a state keeps its old lines', () => {
  assert.deepEqual(lines(home('not_counted', 'en', false)), ['Not counted', 'Has records']);
  assert.deepEqual(lines(home(undefined, 'en')), ['No record', 'Not reported']);
});

test('Settings uses the page\'s words for a read store', () => {
  const swift = readFileSync(new URL('../../../native/ModelPlanSettings/Sources/ModelPlanSettings/SubscriptionCapabilities.swift', import.meta.url), 'utf8');
  for (const [name, key] of [['noRecords', 'noRecord'], ['notCounted', 'notCounted']]) {
    assert.ok(swift.includes(`static let ${name} = SettingsText("${teUsageWords.en[key]}", "${teUsageWords['zh-CN'][key]}")`), name);
  }
});
