// SPDX-License-Identifier: MIT
// #3293: what Usage and Where claim about records that match no account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { usageHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/usage.js';
import { whereHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/where.js';

const now = new Date(2026, 11, 17, 12).getTime();
const account = 'codex-account';
const codex = { id: account, account: { subscriptionRef: account, plan: {} },
  row: { id: 'codex', name: { en: 'Codex', zh: 'Codex' } }, consent: false };
const binding = (over = {}) => ({ source: 'codex', subscriptionRef: null, state: 'unbound', reason: 'before_cutoff', sessions: 1,
  tokens: { total: 500, output: 500, complete: true }, slots: [0, 0, 0, 0, 500], costUsd: null, pricedTokens: 0, ...over });
const session = (sessionRef, subscriptionRef, over = {}) => ({ sessionRef, subscriptionRef, source: 'codex', model: null, effort: null,
  title: null, projectRef: null, projectKind: 'none', projectLabel: null, projectState: 'shown', tokens: { total: 500 },
  firstObservedAt: new Date(now - 7_200_000).toISOString(), lastObservedAt: new Date(now - 3_600_000).toISOString(), ...over });
const fixture = ({ bindings, sessions = [], running = [] }) => ({
  subscriptions: [{ subscriptionRef: account }],
  details: { sessions: running.map(sessionRef => ({ sessionRef, subscriptionRef: null, state: 'running' })) },
  history: { coverage: 'local-history', subscriptions: [], usage: { measure: 'total-tokens', recent30d: {
    bindings, sessions, projects: [], subscriptionProjects: [], otherSessions: { count: 0 }, otherProjects: { count: 0 } } } },
});
const usage = (data, selected, locale) =>
  usageHTML(data, [codex], [codex], selected, [], now, now, '30d', locale, () => '', () => '', () => '');
const where = (data, selected, locale, rows = [codex]) =>
  whereHTML(data, rows, rows, selected, '30d', { locale, showProjectNames: true }, now, now, () => '');
const pageText = page => page.top + page.lower;

const languages = [
  ['en', { records: 'Records without an account', whereRecords: 'More records with an unknown account',
    sessionClaim: /sessions? without an account|[1-9]\d* more with an unknown account|[1-9]\d* sessions?\b/i,
    noProjects: 'No projects recorded', noConfirmedProjects: 'No confirmed projects', idle: 'All idle', running: 'Running',
    noUse: 'No confirmed use', notInTotal: '500 tokens · not in total', empty: 'No sessions recorded' }],
  ['zh-CN', { records: '没对上账号的记录', whereRecords: '另有记录账号不明', sessionClaim: /没对上账号 · [^<]*会话|[1-9]\d* 个会话/,
    noProjects: '没有项目记录', noConfirmedProjects: '没有已确认的项目', idle: '都空闲', running: '运行中',
    noUse: '没有已确认的用量', notInTotal: '500 token · 未计入合计', empty: '没有会话记录' }],
];

for (const [locale, words] of languages) {
  // Imports and Codex background review runs belong to no listed session.
  for (const [kind, over] of [['imports', { reason: 'imported_without_session', sessions: 0 }],
    ['background reviews', { reason: undefined, sessions: 0 }]]) {
    test(`#3293 ${kind} only: Usage and Where claim no session without an account (${locale})`, () => {
      const data = fixture({ bindings: [binding(over)] });
      for (const selected of [codex, undefined]) for (const [page, records] of [[usage(data, selected, locale), words.records],
        [where(data, selected, locale), words.whereRecords]]) {
        assert.ok(pageText(page).includes(records), 'the records are named');
        assert.doesNotMatch(pageText(page), words.sessionClaim);
      }
    });
  }

  test(`#3293 unconfirmed records alone: the chart title and its key agree (${locale})`, () => {
    const page = usage(fixture({ bindings: [binding()] }), codex, locale);
    assert.ok(/<h2[^>]*>[^<]*/.exec(page.lower)[0].includes(words.noUse), 'the title says that nothing is confirmed');
    assert.ok(page.lower.includes(`${words.records} · ${words.notInTotal}`), 'the chart names its only series');
  });

  for (const sessions of [0, 2]) {
    test(`#3293 a full Where list names unconfirmed ${sessions ? 'sessions' : 'records'} below the projects (${locale})`, () => {
      const own = Array.from({ length: 4 }, (_, index) => session('own' + index, account));
      const other = Array.from({ length: sessions }, (_, index) => session('other' + index, null));
      const data = fixture({ sessions: [...own, ...other], bindings: [
        binding({ subscriptionRef: account, state: 'bound', reason: undefined, sessions: own.length }),
        binding({ sessions, reason: sessions ? 'before_cutoff' : 'imported_without_session' }),
      ] });
      data.history.usage.recent30d.subscriptionProjects = [{ subscriptionRef: account, sessionCount: 4, projects: [], otherProjects: 0 }];
      const page = where(data, codex, locale);
      assert.ok(page.top.includes('te-where-unconfirmed'));
      if (sessions) {
        // The screen counts visible rows after layout, including when the list scrolls.
        assert.equal(page.header, undefined);
        assert.doesNotMatch(page.top, /data-role="te-where-position"/);
      }
      const line = /data-role="te-where-account"[^>]*>([^<]+)/.exec(page.lower)?.[1];
      const expected = sessions ? (locale === 'en' ? '2 more with an unknown account' : '另有 2 个会话账号不明') : words.whereRecords;
      assert.equal(line, expected);
      assert.ok(page.lower.includes(locale === 'en' ? '4 sessions' : '4 个会话'));
    });
  }

  test(`#3293 unconfirmed sessions only: Where does not say that no project was recorded (${locale})`, () => {
    const data = fixture({ bindings: [binding()], sessions: [session('u1', null, { projectKind: 'named', projectRef: 'p', projectLabel: 'demo' })] });
    const page = where(data, codex, locale);
    assert.match(page.top, /demo/);
    assert.ok(!page.lower.includes(words.noProjects), 'the sessions above have projects');
    assert.ok(page.lower.includes(words.noConfirmedProjects));
    // With nothing at all, the page still says that nothing was recorded.
    assert.ok(where(fixture({ bindings: [] }), codex, locale).lower.includes(words.noProjects));
  });

  test(`#3293 a running unconfirmed session: no "all idle" is written over it (${locale})`, () => {
    const bindings = [binding(), binding({ subscriptionRef: account, state: 'bound', reason: undefined })];
    const sessions = [session('own', account), session('u1', null)];
    const running = where(fixture({ bindings, sessions, running: ['u1'] }), codex, locale);
    assert.ok(running.top.includes(words.running));
    assert.ok(!running.lower.includes(words.idle));
    assert.ok(where(fixture({ bindings, sessions }), codex, locale).lower.includes(words.idle), 'both idle: still said');
  });

  test(`#4682 a headline with the day of the records leaves the note a line of its own (${locale})`, () => {
    const data = fixture({ bindings: [binding()], sessions: [session('u1', null)] });
    const note = locale === 'en' ? '1 with an unknown account' : '其中 1 个会话账号不明';
    // Counted yesterday: the headline says the date, and the note stands at the foot.
    const kept = whereHTML(data, [codex], [codex], undefined, '30d', { locale, showProjectNames: true }, now - 86_400_000, now, () => '');
    assert.match(kept.lower, /data-role="te-where-retained"/);
    assert.match(kept.lower, new RegExp(`<p class="te-muted te-where-unknown" data-role="te-where-account"[^>]*>${note}</p>`));
    // Counted today, the note takes the headline's right edge, and the foot layout rides along for a long headline.
    const drawn = where(data, undefined, locale).lower;
    assert.match(drawn, new RegExp(`>${note}</small></h2>`));
    assert.match(drawn, new RegExp(`<template>.*<p class="te-muted te-where-unknown"[^>]*>${note}</p>.*</template>`, 's'));
  });

  test(`#3293 a tool without a confirmed subscription still lists its unconfirmed sessions on Where (${locale})`, () => {
    const signedOut = { ...codex, id: 'codex', account: undefined };
    const data = fixture({ bindings: [binding({ reason: 'signed_out_at_read' })], sessions: [session('u1', null)] });
    data.subscriptions = [];
    const page = where(data, signedOut, locale, [signedOut]);
    assert.match(page.top, /data-reading-owner="unbound"/);
    assert.ok(!page.top.includes(words.empty));
    assert.ok(page.top.includes('te-where-unconfirmed'));
  });
}
