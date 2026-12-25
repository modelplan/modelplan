// SPDX-License-Identifier: MIT
// #2991: Quota, Usage and Settings name one local usage state: read and empty, not counted, not offered or not allowed yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
const lines = markup => [...markup.matchAll(/<small[^>]*>([^<]*)<\/small>/g)].map(match => match[1].replaceAll('&#39;', "'"));
const rowWord = markup => /<span class="te-muted"[^>]*>([^<]*)</.exec(markup.top)[1].replaceAll('&#39;', "'");

const states = {
  en: { consent_required: ['Not allowed yet', 'Allow in Settings'], empty: ['No record', 'No records in 30 days'],
    not_counted: ['Not counted', 'Has records'], not_offered: ['Not provided', 'Not reported'],
    partial: ['Incomplete'], off: ['Off'], privacy_blocked: ['Off'], denied: ["Can't read"] },
  'zh-CN': { consent_required: ['还没允许', '在设置里允许'], empty: ['没有记录', '近 30 天没有记录'],
    not_counted: ['未计入', '本机有记录'], not_offered: ['不提供', '这家不给用量'],
    partial: ['不完整'], off: ['已关闭'], privacy_blocked: ['已关闭'], denied: ['读不到'] },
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

test('midnight keeps the state, and a tool without a state names the gap only', () => {
  assert.deepEqual(lines(home('not_counted', 'en', false)), ['Not counted', 'Has records']);
  // #2590: without a state the catalogue decides, and Grok Build has a source of its own.
  assert.deepEqual(lines(home(undefined, 'en')), ['No record']);
});

test('the Usage row shows the vendor caption only for a tool without a source, by the engine\'s state first', () => {
  for (const [locale, caption] of [['en', 'Not reported'], ['zh-CN', '这家不给用量']]) {
    const captioned = (state, id = 'grok') => {
      const member = { ...row, row: { ...row.row, id } }, reply = data(state);
      for (const entry of reply.history.providerHistory) entry.tool = id;
      return usageHTML(reply, [member], [member], undefined, [], now, now, '30d', locale, none, none, none).top.includes(caption);
    };
    assert.ok(captioned('not_offered'));
    assert.ok(captioned(undefined, 'kiro'), 'an engine without the state');
    for (const state of ['empty', 'not_counted', 'consent_required', undefined]) assert.ok(!captioned(state), String(state));
    assert.ok(!captioned('empty', 'kiro'), 'the engine read a source');
  }
});

for (const [locale, table] of Object.entries(states)) {
  const words = teUsageWords[locale];
  test(`review 1: "empty" names the 30 days the engine looked at (${locale})`, () => {
    assert.match(words.historyEmpty, /30/);
    assert.match(lines(home('empty', locale))[1], /30/);
    assert.ok(page('empty', locale, row).lower.includes(words.historyEmpty));
  });
  test(`review 2: a partial read is incomplete, never without a record (${locale})`, () => {
    assert.equal(rowWord(page('partial', locale)), table.partial[0]);
    assert.ok(!(home('partial', locale) + page('partial', locale).top).includes(words.noRecord));
  });
  test(`review 3: turned off is not a failed read (${locale})`, () => {
    for (const state of ['off', 'privacy_blocked', 'denied']) assert.equal(rowWord(page(state, locale)), table[state][0], state);
  });
  test(`review 4: the Usage row tells "not offered" from "read and empty" (${locale})`, () => {
    assert.equal(rowWord(page('empty', locale)), words.noRecord);
    assert.equal(rowWord(page('not_offered', locale)), table.not_offered[0]);
  });
}

// Review 5: Usage · All. Codex and Claude Code feed the totals; Grok Build and Antigravity have records that the totals leave out.
const named = (id, name) => ({ id: id + '-account', windows: [], account: { subscriptionRef: id + '-account', plan: {} }, consent: false,
  row: { id, name: { en: name, zh: name } } });
const [codex, claude, grok, antigravity] = [named('codex', 'Codex'), named('claude', 'Claude Code'), named('grok', 'Grok Build'), named('antigravity', 'Antigravity')];
const all = (members, visible, locale, tokens, states, instant = now, range = '30d') => usageHTML({
  subscriptions: members.map(member => ({ subscriptionRef: member.id })),
  history: { coverage: 'local-history', daily: [], hourly: [], providerHistory: Object.entries(states).map(([tool, availability]) => ({ tool, availability })),
    subscriptions: tokens === undefined ? [] : [{ subscriptionRef: codex.id, sources: [{ source: 'codex' }],
      usage: Object.fromEntries(['today', 'recent7d', 'recent30d'].map(key => [key, { state: 'measured', tokens, unit: 'output' }])) }] },
}, members, visible, undefined, [], instant, now, range, locale, none, none, none);

for (const [locale, one, two, count, single] of [['en', 'Not counted: Grok Build', 'Not counted: Grok Build, Antigravity', 'Not counted: 2 tools', 'Not counted: 1 tool'],
  ['zh-CN', '未计入：Grok Build', '未计入：Grok Build、Antigravity', '未计入：2 个工具', '未计入：1 个工具']]) {
  const words = teUsageWords[locale], uncounted = { grok: 'not_counted', antigravity: 'not_counted' };
  test(`review 5: All never says that nothing was recorded above rows that are not counted (${locale})`, () => {
    // Also after midnight, and beside a tool that has no record.
    for (const [instant, range] of [[now, '30d'], [now, 'today'], [now + 86_400_000, 'today']]) for (const states of [uncounted, { grok: 'not_counted', antigravity: 'empty' }]) {
      const { lower } = all([grok, antigravity], [grok, antigravity], locale, undefined, states, instant, range);
      assert.ok(lower.includes(words.historyNotCounted));
      assert.ok(!lower.includes(words.empty) && !lower.includes(words.noToday));
    }
    assert.ok(all([grok], [grok], locale, undefined, { grok: 'empty' }).lower.includes(words.empty), 'an empty tool keeps the sentence');
  });
  test(`review 5: under a total, All names the tools it leaves out, from another page too (${locale})`, () => {
    for (const tokens of [5000, 0]) {
      const first = all([codex, grok], [codex], locale, tokens, { grok: 'not_counted' });
      assert.ok(first.lower.includes(`>${one}</span>`), 'page 1 names a tool of page 2');
      assert.ok(first.lower.includes(`data-compact="${single}" title="${one}"`), 'one name that does not fit has its number too');
      assert.match(first.lower, / data-foot>/);
      assert.ok(!first.lower.includes(words.empty));
    }
    const both = all([codex, grok, antigravity], [codex], locale, 5000, uncounted).lower;
    assert.ok(both.includes(`>${two}</span>`) && both.includes(`data-compact="${count}"`));
    const waiting = all([codex, claude, grok], [codex], locale, 5000, { claude: 'consent_required', grok: 'not_counted' }).lower;
    assert.ok(waiting.includes(words.historyNotAllowedFor.replace('{tools}', 'Claude Code')) && waiting.includes(one), 'beside a waiting tool');
    assert.doesNotMatch(all([codex, grok], [codex], locale, 5000, { grok: 'empty' }).lower, /data-foot|te-usage-waiting/);
  });
}

// R1: All claims "nothing recorded" only when its tools were read. The hover of an empty bar says the same as the block.
// After a measured zero the hours still ahead are empty bars without a figure.
const titles = markup => [...markup.matchAll(/data-height="[^"]*" title="([^"]*)"/g)].map(match => match[1]);
const blocks = (locale, states) => [[now, '30d'], [now, 'today'], [now + 86_400_000, 'today']]
  .map(([instant, range]) => all([grok], [grok], locale, undefined, states, instant, range).lower);
for (const [locale, sentence] of [['en', 'No figures to total yet'], ['zh-CN', '还没有能加总的数据']]) {
  const words = teUsageWords[locale];
  for (const state of ['partial', 'stale', 'denied', 'not_supported_yet', 'off', 'privacy_blocked']) {
    test(`R1: All with a "${state}" tool and no figure does not say that nothing was recorded (${locale})`, () => {
      for (const lower of blocks(locale, { grok: state })) {
        assert.ok(lower.includes(`>${sentence}</p>`));
        assert.ok(!lower.includes(words.empty) && !lower.includes(words.noToday));
      }
      const bars = titles(all([codex, grok], [codex], locale, 0, { grok: state }, now, 'today').lower);
      assert.ok(bars.some(title => title.endsWith(' · ' + sentence)));
      assert.ok(!bars.some(title => title.includes(words.empty)));
    });
  }
  test(`R1: an empty, undetected or unnamed tool keeps today's sentence (${locale})`, () => {
    for (const states of [{ grok: 'empty' }, { grok: 'not_detected' }, {}]) {
      const [month, today, midnight] = blocks(locale, states);
      assert.ok(month.includes(`>${words.empty}</p>`) && today.includes(`>${words.empty}</p>`));
      assert.ok(midnight.includes(`>${words.noToday}</p>`));
      assert.ok(titles(all([codex, grok], [codex], locale, 0, states, now, 'today').lower).some(title => title.endsWith(' · ' + words.empty)));
    }
  });
}

test('review 6: the release note limits its claim to tools outside the usage totals', t => {
  const note = new URL('../../../../changelog.d/usage-source-state-2991.md', import.meta.url);
  // A release collates the fragments and removes them.
  if (!existsSync(note)) return t.skip('released');
  assert.match(readFileSync(note, 'utf8'), /For tools whose records are not in the usage totals, "Synced" no longer appears only because a permission exists/);
});

test('Settings uses the page\'s words for a read store', () => {
  const swift = readFileSync(new URL('../../../native/ModelPlanSettings/Sources/ModelPlanSettings/SubscriptionCapabilities.swift', import.meta.url), 'utf8');
  for (const [name, key] of [['noRecords', 'noRecord'], ['noRecentRecords', 'historyEmpty'], ['notCounted', 'notCounted'], ['notProvided', 'notProvided'], ['incomplete', 'incomplete']]) {
    assert.ok(swift.includes(`static let ${name} = SettingsText("${teUsageWords.en[key]}", "${teUsageWords['zh-CN'][key]}")`), name);
  }
});
