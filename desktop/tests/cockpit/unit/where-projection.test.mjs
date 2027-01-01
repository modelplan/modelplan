// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from "../compiled-study-link.mjs";

linkCompiledStudy();
const { projectWhere } = await import("../../../cockpit/.tmp/compiled/src/display/where.js");
const { renderWhere } = await import("../../../cockpit/.tmp/compiled/src/skins/te/where.js");

const now = new Date(2026, 11, 29, 12).getTime();
const first = new Date(2026, 11, 28, 9, 10).toISOString();
const today = new Date(2026, 11, 29, 9, 10).toISOString();
const account = '0000000000000001';
const row = { id: account, row: { id: 'codex', name: { en: 'Codex', zh: 'Codex' } },
  account: { subscriptionRef: account, plan: { name: { en: 'Work', zh: '工作' } } } };
const session = (over = {}) => ({
  sessionRef: '00000000000000a1', subscriptionRef: account, source: 'codex',
  projectKind: 'repo', projectLabel: 'Workshop', projectState: 'named', projectRef: 'p1',
  firstObservedAt: first, lastObservedAt: new Date(now - 60_000).toISOString(),
  model: 'older', effort: 'low', lastModel: { model: 'alpha', effort: 'high', fast: true },
  tokens: { total: 3_600_000, complete: true }, costState: 'priced', costUsd: 4.2,
  tokenShares: [{ base: 'all', state: 'known', percent: 18 }, { base: 'subscription', state: 'known', percent: 45 }],
  ...over,
});
const measured = { state: 'measured', tokensPerSecond: 41, usualTokensPerSecond: 86,
  short: { en: '41 t/s', zh: '41 t/s' }, text: { en: '41 t/s · usually 86', zh: '41 t/s · 平时 86' },
  spoken: { en: 'Measured output speed: 41 tokens per second, usually 86', zh: '实测输出速度每秒 41 个 token，平时 86' } };

function page(sessions, { locale = 'en', selected, showProjectNames = true, range = '7d', live, rows = [row], unlisted = 0, unlistedUnknown = 0 } = {}) {
  const unknown = sessions.filter(s => s.subscriptionRef === null).length + unlistedUnknown;
  const window = { sessions, projects: [], otherProjects: { count: 0 }, otherSessions: { count: unlisted },
    bindings: unknown ? [{ source: 'codex', subscriptionRef: null, sessions: unknown }] : [] };
  const data = { subscriptions: rows.map(r => r.account),
    details: { publishedModels: [{ id: 'alpha', name: 'Alpha' }, { id: 'older', name: 'Older' }], sessions: live ? [live] : [] },
    history: { coverage: 'local-history', usage: { measure: 'total-tokens', today: window, recent7d: window, recent30d: window } } };
  return projectWhere(data, rows, rows, selected, range, { locale, showProjectNames }, now, now, [], new Set(['alpha', 'older']));
}

test('Where uses the engine share for the chosen scope and the last model for both destinations', () => {
  const all = page([session()]);
  const s = all.listedRows[0];
  assert.equal(all.columnLabel, 'Token share');
  assert.equal(s.share.prefix + s.share.figure + s.share.suffix, '18% of total');
  assert.equal(s.share.spoken, '18% of all tokens used in the last 7 days.');
  assert.deepEqual(s.details.usage, ['18% of all tokens, last 7 days', '3.6M tokens · est. $4.20']);
  assert.equal(s.details.records, 'First 26h ago · last 1m ago');
  assert.equal(s.details.status, 'Idle');
  assert.equal(s.modelID, 'alpha');
  assert.equal(s.effort, 'high');
  assert.equal(s.details.model, 'Alpha');
  assert.equal(s.details.effort, 'H · Fast');
  const noEffort = page([session({ lastModel: { model: 'alpha', fast: true } })]).listedRows[0];
  assert.equal(noEffort.details.effort, 'Fast');
  assert.match(s.openModel, /Models.*Alpha.*high/i);
  assert.match(s.openTool, /Where.*Codex.*Work/);
  const one = page([session()], { selected: row }).listedRows[0];
  assert.equal(one.member, undefined);
  assert.equal(one.modelID, 'alpha');
  assert.equal(one.share.detail, '45% of tokens used here, 7d');
  assert.equal(one.share.spoken, '45% of all tokens used with this Codex subscription in the last 7 days.');
  assert.equal(page([session()], { selected: row, range: 'today' }).listedRows[0].share.detail, '45% of tokens used here today');
  assert.equal(page([session()], { range: 'today' }).listedRows[0].share.detail, '18% of all tokens today');
});

test('Today details and spoken shares identify the same scope in both languages', () => {
  for (const [locale, selected, detail, spoken] of [
    ['en', undefined, '18% of all tokens today', '18% of all tokens today'],
    ['en', row, '45% of tokens used here today', '45% of tokens used here today'],
    ['zh-CN', undefined, '占全部订阅今天 token 的 18%', '占全部订阅今天 token 的 18%'],
    ['zh-CN', row, '占本订阅今天 token 的 45%', '占本订阅今天 token 的 45%'],
  ]) {
    const result = page([session()], { locale, selected, range: 'today' }).listedRows[0];
    assert.equal(result.details.usage[0], detail);
    assert.equal(result.share.spoken, spoken);
  }
});

test('Where uses the Chinese token, date and range words, including the under-one state', () => {
  const s = page([session()], { locale: 'zh-CN' }).listedRows[0];
  assert.equal(s.title, 'Workshop · 12/28 09:10');
  assert.equal(s.titleParts.suffix, ' · 12/28');
  assert.deepEqual(s.details.usage, ['占近 7 天全部 token 的 18%', '3.6M token · 估算 $4.20']);
  assert.equal(s.details.records, '首次 26 小时前 · 最近 1 分钟前');
  assert.equal(s.details.status, '空闲');
  const tiny = session({ tokenShares: [{ base: 'all', state: 'under-one-percent' }] });
  const view = page([tiny], { locale: 'zh-CN' });
  assert.equal(view.columnLabel, 'token 占比');
  const { prefix, figure, suffix } = view.listedRows[0].share;
  assert.equal(prefix + figure + suffix, '占 <1%');
  const { top, lower } = renderWhere(view, () => '', tiny.sessionRef);
  assert.match(top, /<strong>&lt;1<\/strong>%/);
  assert.match(lower, /&lt;1%/);
  assert.doesNotMatch(top + lower, /&amp;lt;|<1/);
  assert.equal(page([session()], { locale: 'zh-CN', selected: row }).listedRows[0].share.detail, '占本订阅近 7 天 token 的 45%');
});

test('Where never guesses a share from the listed tokens or the legacy fraction', () => {
  for (const tokenShares of [undefined, [{ base: 'all', state: 'total-incomplete' }], [{ base: 'subscription', state: 'known', percent: 45 }]]) {
    const view = page([session({ share: 0.18, tokenShares, costState: 'partial' })]);
    assert.equal(view.columnLabel, 'Tokens');
    const s = view.listedRows[0];
    assert.equal(s.share, undefined);
    assert.deepEqual(s.details.usage, ['3.6M tokens', 'Partial est. $4.20']);
    assert.match(s.details.costHint, /models with a published price/);
  }
  const s = page([session({ costState: 'partial' })]).listedRows[0];
  const zh = page([session({ costState: 'partial' })], { locale: 'zh-CN' }).listedRows[0];
  assert.equal(s.details.costHint, 'Estimated cost of the models with a published price: $4.20. The other models in this session have no published price.');
  assert.equal(zh.details.costHint, '已计价部分约 $4.20，其余模型没有公开价格');
  assert.equal(s.details.usage[1], '3.6M · partial est. $4.20');
  assert.deepEqual(page([session({ costState: 'unpriced', costUsd: null })]).listedRows[0].details.usage,
    ['18% of all tokens, last 7 days', '3.6M tokens']);
});

test('Both spoken fallback titles name the first record in both languages', () => {
  for (const [locale, project, unnamed] of [
    ['en', 'Workshop, first recorded 2026-12-28 at 09:10', 'Session, first recorded 2026-12-28 at 09:10'],
    ['zh-CN', 'Workshop，首次记录于 2026-12-28 09:10', '会话，首次记录于 2026-12-28 09:10'],
  ]) {
    assert.equal(page([session()], { locale }).listedRows[0].spokenTitle, project);
    assert.equal(page([session()], { locale, showProjectNames: false }).listedRows[0].spokenTitle, unnamed);
  }
});

test('Where uses the first record for dates, detail, speech and stable minute numbers', () => {
  const duplicate = session({ sessionRef: '00000000000000a2', sameMinuteNumber: 2 });
  const [a, b, c] = page([session({ sameMinuteNumber: 1 }), duplicate,
    session({ sessionRef: '00000000000000a3', firstObservedAt: today })]).listedRows;
  assert.equal(a.title, 'Workshop · Dec 28, 09:10');
  assert.equal(a.titleParts.suffix, ' · Dec 28');
  assert.equal(a.spokenTitle, 'Workshop, first recorded 2026-12-28 at 09:10');
  assert.equal(b.title, 'Workshop · Dec 28, 09:10 (2)');
  assert.equal(b.titleParts.suffix, ' · Dec 28 (2)');
  assert.match(b.spokenTitle, /\(2\)/);
  assert.equal(c.titleParts.suffix, ' · 09:10');
  assert.equal(c.title, 'Workshop · Dec 29, 09:10');
  assert.equal(page([duplicate], { locale: 'zh-CN' }).listedRows[0].title, 'Workshop · 12/28 09:10 (2)');
  const named = page([session({ title: 'Given', titleOrigin: 'named' })]).listedRows[0];
  assert.equal(named.title, 'Given');
  assert.equal(named.titleParts, undefined);
  for (const titleOrigin of ['first-message', 'unknown']) {
    assert.equal(page([session({ title: 'Private', titleOrigin })]).listedRows[0].title, a.title);
  }
});

test('Where keeps private names out of every title and project, and keeps the distinct project kinds', () => {
  const hidden = page([session({ title: 'Private', titleOrigin: 'named', firstObservedAt: today })], { showProjectNames: false });
  assert.doesNotMatch(JSON.stringify(hidden), /Workshop|Private/);
  assert.equal(hidden.listedRows[0].titleParts.name, 'Session');
  assert.equal(hidden.listedRows[0].details.project, 'Project name hidden');
  const redacted = page([session({ projectState: 'hidden', projectLabel: 'PRIVATE' })]);
  assert.doesNotMatch(JSON.stringify(redacted), /PRIVATE/);
  assert.equal(redacted.listedRows[0].titleParts.name, 'Session');
  // A real project may have the same name as the fallback label.
  const named = page([session({ projectLabel: 'No project' })]);
  assert.equal(named.listedRows[0].titleParts.name, 'No project');
  for (const [projectKind, projectState, expected] of [
    ['none', 'none', 'Session'], ['repo', 'hidden', 'Session'], ['repo', 'unnamed', 'Unnamed project'],
    ['independent', 'unnamed', 'Independent chats'], ['home', 'unnamed', 'Home folder'],
  ]) {
    const s = page([session({ projectKind, projectState, projectLabel: null })]).listedRows[0];
    assert.equal(s.titleParts.name, expected);
  }
});

test('Only the model used for the details supplies its approximation flag', () => {
  const model = over => page([session(over)]).listedRows[0].details.model;
  assert.equal(model({ modelApprox: true }), 'Alpha');
  assert.equal(model({ modelApprox: true, lastModel: { model: 'alpha', approx: false } }), 'Alpha');
  // The engine leaves the flag out for an exact last model.
  assert.equal(model({ modelApprox: true, lastModel: { model: 'alpha' } }), 'Alpha');
  assert.equal(model({ modelApprox: false, lastModel: { model: 'alpha', approx: true } }), '≈Alpha');
  assert.equal(model({ lastModel: undefined, modelApprox: true }), '≈Older');
});

test('Where keeps unknown accounts out of the headline count, share and tool links in both scopes', () => {
  const unknown = session({ sessionRef: '00000000000000a2', subscriptionRef: null });
  for (const selected of [undefined, row]) {
    const view = page([session(), unknown], { selected });
    assert.equal(view.sessionCount, 1);
    assert.equal(view.projectTotal, 1);
    assert.deepEqual(view.shownProjects.map(p => [p.sessions, p.tokens]), [[1, 3_600_000]]);
    assert.equal(view.accountNotice.line, '1 more with an unknown account');
    assert.equal(view.accountNotice.full, "ModelPlan can't tell which account this session used, so it isn't counted under any subscription. Quota readings aren't affected.");
    const s = selected ? view.group.sessions[0] : view.listedRows[1];
    assert.equal(s.unknownAccount, true);
    assert.equal(s.details.tool, 'Codex · unknown account');
    assert.equal(s.member, undefined);
    assert.equal(s.modelID, 'alpha');
    assert.equal(s.share, undefined);
  }
  const all = page([unknown], { locale: 'zh-CN' });
  assert.equal(all.columnLabel, 'token');
  assert.equal(all.accountNotice.line, '另有 1 个会话账号不明');
  assert.equal(all.accountNotice.full, '无法确认是哪个账号用的，没算进任何订阅；额度读数不受影响');
});

test('A capped list keeps "listed" when unknown accounts are outside it, not beside their rows', () => {
  const unknown = session({ sessionRef: '00000000000000a2', subscriptionRef: null });
  for (const selected of [undefined, row]) {
    const outside = page([session()], { selected, unlisted: 2, unlistedUnknown: 1 });
    assert.equal(outside.conclusion, '7d · 1 session listed · 1 project');
    const beside = page([session(), unknown], { selected, unlisted: 2 });
    assert.equal(beside.conclusion, '7d · 1 session · 1 project');
  }
});

test('Where reads speed only from the same running session and account, and uses the engine’s words', () => {
  const s = session();
  const live = { sessionRef: s.sessionRef, subscriptionRef: account, state: 'running', liveSpeed: measured };
  const speed = (over, locale = 'en') => page([s], { live: { ...live, ...over }, locale }).listedRows[0].speed;
  assert.equal(speed({}).full, measured.text.en);
  assert.equal(speed({}, 'zh-CN').full, measured.text.zh);
  assert.equal(speed({}).short, measured.short.en);
  assert.equal(speed({ state: 'idle' }), undefined);
  assert.equal(speed({ subscriptionRef: null }), undefined);
  assert.equal(speed({ liveSpeed: { state: 'missing' } }), undefined);
  const wide = { ...measured, tokensPerSecond: 123, usualTokensPerSecond: 456, short: { en: '123 t/s', zh: '123 t/s' },
    text: { en: '123 t/s · usually 456', zh: '123 t/s · 平时 456' } };
  assert.equal(speed({ liveSpeed: wide }).full, wide.short.en);
  assert.equal(speed({ liveSpeed: wide }, 'zh-CN').full, wide.text.zh);
});

test('Where uses hours up to 36 hours and short English headline ranges', () => {
  const age = hours => session({ firstObservedAt: new Date(now - hours * 3_600_000).toISOString() });
  const view = page([age(35), age(36)], { range: '30d' });
  assert.deepEqual(view.listedRows.map(s => s.details.records), ['First 35h ago · last 1m ago', 'First 1d ago · last 1m ago']);
  assert.equal(view.conclusion, '30d · 2 sessions · 1 project');
  assert.equal(page([age(35)], { locale: 'zh-CN' }).listedRows[0].details.records, '首次 35 小时前 · 最近 1 分钟前');
});

test('Where tells same-tool subscriptions apart without exposing account references', () => {
  const twin = { ...row, id: '0000000000000002', account: { ...row.account, subscriptionRef: '0000000000000002' } };
  const view = page([session(), session({ subscriptionRef: twin.id })], { rows: [row, twin] });
  assert.deepEqual(view.listedRows.map(s => s.tool), ['Codex · Work 1', 'Codex · Work 2']);
  assert.equal(view.listedRows[0].details.plan, ' · Work 1');
  assert.equal(view.listedRows[0].openTool, 'Open Where for Codex · Work 1');
});
