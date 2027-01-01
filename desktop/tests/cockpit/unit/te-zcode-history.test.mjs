// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { modelKeys } from '../../../cockpit/.tmp/compiled/src/skins/te/quota.js';
import { modelMap } from '../../../cockpit/.tmp/compiled/src/skins/te/models.js';
import { usageHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/usage.js';
import { whereHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/where.js';
import { renderHomeUsage } from '../quota-page-fixture.mjs';

globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
const now = new Date(2026, 11, 17, 12).getTime();
const row = { id: 'zai-account', account: { subscriptionRef: 'zai-account' },
  row: { id: 'zai', name: { en: 'ZCode', zh: 'ZCode' } }, consent: false };
const costRow = (model, tokens, source = 'zcode') => ({ model, source, pricedTokens: 0, unpricedTokens: tokens });
const published = (id, name, efforts) => ({ id, name, efforts, recommended: 'max' });
const tier = { effort: 'max', label: 'Max', ability: 90, cost: 1, time: null };
const fixture = () => ({
  subscriptions: [{ subscriptionRef: row.id }],
  history: { coverage: 'local-history',
    subscriptions: [{ subscriptionRef: row.id, sources: [{ source: 'zcode' }] }],
    cost: { basis: 'api-list-price', currency: 'USD', daily: [], hourly: [], models: { today: [], recent7d: [], recent30d: [
      costRow('glm', 125_000_000), costRow('glm-5.4', 1_900_000_000),
      costRow('glm-5.3-flash', 75_000_000), costRow('unknown', 9_000_000_000),
      costRow('glm', 9_000_000_000, 'codex'),
    ] } },
    usage: { measure: 'total-tokens', recent30d: { sessions: [], projects: [], subscriptionProjects: [],
      otherSessions: { count: 0 }, otherProjects: { count: 0 } } },
  },
  details: { publication: { publicationId: 'test', models: [
    published('glm-5.4', 'GLM-5.4', [tier]), published('glm', 'GLM-5.3', [tier]),
    published('glm-5.3-flash', 'GLM-5.3-Flash', [tier]),
  ] }, effortComparisons: { publicationId: 'test', today: [], recent7d: [], recent30d: [],
    ladders: [], fallbackLadders: [] } },
});
const keys = (data, range = '30d', currentDay = true, member = row) => modelKeys(data, [member], range, now, false, currentDay);
const where = (data, selected = row, at = now, range = '30d') =>
  whereHTML(data, [row], [row], selected, range, { locale: 'en' }, at, now, () => '');

test('#2095 a subscription without session-ranked models uses its Usage models for keys and the chart', () => {
  const data = fixture();
  const blank = () => '';
  const usage = usageHTML(data, [row], [row], row, [], now, now, '30d', 'en', blank, blank, blank);
  const usedIDs = [...usage.top.matchAll(/data-reading="usage:30d:zai-account:([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(usedIDs, ['glm-5.4', 'glm', 'glm-5.3-flash']);
  const models = keys(data);
  assert.deepEqual(models.map(key => [key.model.id, key.current]), usedIDs.map(id => [id, null]));
  assert.deepEqual(models[0].ladder.efforts, ['max']);
  assert.match(modelMap(models, models[0], null, false, 'en').html, /GLM-5\.4/);
  assert.deepEqual(keys(data, '7d'), []);
  assert.deepEqual(keys(data, '30d', false), []);
  assert.deepEqual(keys(data, '30d', true, { ...row, consent: true }), []);
  assert.deepEqual(keys(data, '30d', true, { ...row, account: undefined }), []);
  data.subscriptions.push({ subscriptionRef: 'another-account' });
  data.history.subscriptions.push({ subscriptionRef: 'another-account', sources: [{ source: 'zcode' }] });
  assert.deepEqual(keys(data), [], 'ambiguous source binding must not contribute');
});

test('#2095 session-ranked models take precedence and live-only models remain available', () => {
  const data = fixture();
  const comparisons = data.details.effortComparisons;
  const ranked = { scope: row.id, models: [], liveModels: [{ model: 'glm-5.3-flash', current: { effort: 'max' } }] };
  comparisons.ladders.push({ model: 'glm-5.3-flash', current: 'max', efforts: ['max'], targets: [] });
  comparisons.recent30d.push(ranked);
  assert.deepEqual(keys(data).map(key => key.model.id), ['glm-5.4', 'glm', 'glm-5.3-flash']);
  assert.deepEqual(keys(data).map(key => key.current), [null, null, 'max']);
  ranked.models.push({ model: 'glm' });
  assert.deepEqual(keys(data).map(key => key.model.id), ['glm', 'glm-5.3-flash']);
});

test('#2095 Destination explains imported and unbound ZCode history without listing it under an account', () => {
  const data = fixture(), usage = data.history.usage.recent30d;
  assert.match(where(data).top, /Records with an unknown account/);
  assert.doesNotMatch(where(data).top, /No sessions recorded/);
  usage.sessions.push({ source: 'zcode', subscriptionRef: null, tokens: { total: 8 } });
  usage.sessions.push({ source: 'codex', subscriptionRef: null, tokens: { total: 8 } });
  assert.match(where(data, null).top, /1 session with an unknown account/);
  assert.doesNotMatch(where(data).top, /role="row"/);
  usage.otherSessions.count = 1;
  assert.match(where(data).top, /At least 1 session with an unknown account/);
  usage.sessions.push({ source: 'zcode', subscriptionRef: null, tokens: { total: 8 } });
  assert.match(where(data).top, /At least 2 sessions with an unknown account/);
  usage.subscriptionProjects.push({ subscriptionRef: row.id, sessionCount: 1 });
  assert.doesNotMatch(where(data).top, /unknown account|without an account/, 'a known bound session may have been capped');
  usage.subscriptionProjects.pop();
  data.history.subscriptions[0].sources = [];
  assert.doesNotMatch(where(data).top, /unknown account|without an account/);
});

test('#2095 Destination preserves the session cap notice for older snapshots', () => {
  const data = fixture(), usage = data.history.usage.recent30d;
  delete usage.subscriptionProjects;
  usage.otherSessions.count = 1;
  const { top } = where(data);
  assert.match(top, /More not listed/);
  assert.doesNotMatch(top, /unknown account|without an account/);
});

test('#2095 Destination does not count zero unassigned sessions for imported history', () => {
  const data = fixture();
  const binding = (reason, sessions) => ({ source: 'zcode', subscriptionRef: null, state: 'unbound', reason, sessions });
  data.history.usage.recent30d.bindings = [binding('imported_without_session', 0)];
  for (const selected of [row, null]) {
    const { top } = where(data, selected);
    assert.match(top, /Records with an unknown account[\s\S]*The import lacks a session ID/);
    assert.doesNotMatch(top, /[0-9]+ sessions? (?:with an unknown|without an) account/);
  }
  data.history.usage.recent30d.bindings.push(binding('signed_out_at_read', 1));
  assert.match(where(data).lower, /1 more with an unknown account/);
  data.history.usage.recent30d.bindings.push(binding('before_cutoff', 1));
  assert.match(where(data).lower, /2 more with an unknown account/);
});

const unboundEntry = (source, over = {}) => ({ source, subscriptionRef: null, state: 'unbound', reason: 'before_cutoff',
  sessions: 1, tokens: { total: 8, output: 8, complete: true }, costUsd: null, pricedTokens: 0, ...over });
const claude = { id: 'claude-account', account: { subscriptionRef: 'claude-account' },
  row: { id: 'claude', name: { en: 'Claude Code', zh: 'Claude Code' } }, consent: false };

test('#2609 Quota never calls a subscription unused while its tool has unassigned history, in both languages', () => {
  const data = fixture(), measured = { state: 'measured', tokens: 0, unit: 'total' };
  data.history.subscriptions[0].usage = { today: measured, recent7d: measured, recent30d: measured };
  data.history.usage.today = { bindings: [] };
  data.history.usage.recent7d = { bindings: [] };
  for (const [locale, none, noneTitle, label, title] of [
    ['en', 'None on this Mac', 'No use on this Mac in this range', 'Unassigned history', /History can’t be linked to an account/],
    ['zh-CN', '本机未用', '本机在此范围内未用', '记录未归到账号', /分不清历史属于哪个账号/],
  ]) {
    const readings = () => {
      const home = renderHomeUsage({ appearance: { locale }, range: '30d', model: { data }, rows: [row], models: [] }, true, now, now);
      // The All column and the selected account's own Today and 7 days rows.
      return [home.column(row), ...home.detailRows(row)];
    };
    // Each reading looks at its own range, so the three ranges get the same history.
    const history = bindings => {
      for (const window of ['today', 'recent7d', 'recent30d']) data.history.usage[window].bindings = bindings;
    };
    history([unboundEntry('zcode')]);
    for (const html of readings()) {
      assert.ok(html.includes(label), locale + ' says the history is unassigned');
      assert.match(html, title);
      assert.ok(!html.includes(none) && !html.includes(noneTitle), locale + ' does not claim there was no use');
    }
    // Sessions without a token count are still use.
    history([unboundEntry('zcode', { tokens: { total: 0, output: 0, complete: false } })]);
    for (const html of readings()) assert.ok(html.includes(label));
    // Another tool's history, or none at all in this range, leaves the measured zero as it was.
    for (const bindings of [[unboundEntry('claude-code')], []]) {
      history(bindings);
      for (const html of readings()) assert.ok(html.includes(none) && !html.includes(label));
    }
    // Unassigned history in the 7 days alone marks that row only.
    data.history.usage.recent7d.bindings = [unboundEntry('zcode')];
    assert.deepEqual(readings().map(html => html.includes(label)), [false, false, true]);
  }
});

test('#2610 Destination counts only the selected account’s unassigned history, in both languages', () => {
  const data = fixture(), usage = data.history.usage.recent30d, rows = [row, claude];
  data.subscriptions.push({ subscriptionRef: claude.id });
  const page = (selected, locale) => {
    const { top, lower } = whereHTML(data, rows, rows, selected, '30d', { locale }, now, now, () => '');
    return top + lower;
  };
  for (const [locale, zcode, plain, one, two, reason] of [
    ['en', /2 more with an unknown account/, /unknown account/, /1 more with an unknown account/, /3 more with an unknown account/, /Used under two accounts/],
    ['zh-CN', /另有 2 个会话账号不明/, /账号不明/, /另有 1 个会话账号不明/, /另有 3 个会话账号不明/, /使用过两个账号/],
  ]) {
    usage.bindings = [unboundEntry('zcode', { sessions: 2, reason: 'two_accounts' })];
    assert.doesNotMatch(page(claude, locale), zcode, 'ZCode history is not a Claude account’s');
    assert.doesNotMatch(page(claude, locale), reason);
    assert.match(page(row, locale), zcode);
    assert.match(page(undefined, locale), zcode);

    usage.bindings.push(unboundEntry('claude-code'));
    const scoped = page(claude, locale);
    assert.match(scoped, plain);
    assert.match(scoped, one);
    assert.doesNotMatch(scoped, /ZCode/);
    assert.doesNotMatch(scoped, reason);
    assert.match(page(undefined, locale), two);
  }
});

test('#2095 Models distinguishes an empty range from used models without published tiers', () => {
  assert.match(modelMap([], undefined, null, false, 'en').html, /No models used in this range/);
  assert.match(modelMap([], undefined, null, false, 'en', 'Local history <unavailable>').html,
    /Local history &lt;unavailable&gt;/);
  const unlisted = { model: published('unlisted', 'Unlisted', []), current: null, base: null };
  assert.match(modelMap([unlisted], unlisted, null, false, 'en').html, /No published tiers/);
  const unscored = { ...unlisted, model: published('glm', 'GLM-5.3', [{ ...tier, cost: null }]) };
  assert.match(modelMap([unscored], unscored, null, false, 'en').html, /No chart data/);
});

test('#2095 Quota describes measured zero usage as local in both languages', () => {
  const data = fixture(), measured = { state: 'measured', tokens: 0, unit: 'total' };
  data.history.subscriptions[0].usage = { today: measured, recent7d: measured, recent30d: measured };
  for (const [locale, label] of [['en', 'None on this Mac'], ['zh-CN', '本机未用']]) {
    const { column } = renderHomeUsage({ appearance: { locale }, range: 'today', model: { data }, rows: [row] }, true, now);
    assert.ok(column(row).includes(label));
  }
});

test('#2592 the usage column describes usage only: a failed ZCode read is neither named there nor called unreported', () => {
  const timedOut = { ...row, account: { ...row.account, lastFailure: { code: 'timeout' } } };
  const firstFailure = { ...row, account: undefined, failed: true };
  for (const [locale, noRecord, notReported, cannotRead] of [
    ['en', 'No record', 'Not reported', "Can't read"], ['zh-CN', '没有记录', '不提供用量', '读不到'],
  ]) {
    const { column, detailRows } = renderHomeUsage({ appearance: { locale }, range: 'today', rows: [row] }, true, now, now);
    const detailRow = item => detailRows(item).join('');
    for (const draw of [column, detailRow]) {
      // #2590: ZCode has a history source, so a gap never says that the vendor reports none; Kiro has no source.
      assert.ok(draw(row).includes(noRecord) && !draw(row).includes(notReported), locale + ' names the gap only');
      assert.ok(draw({ ...row, row: { ...row.row, id: 'kiro' } }).includes(notReported), locale + ' keeps the vendor label');
      // #2501: a vendor with neither local history nor model usage keeps the label too.
      const walletOnly = { ...row, row: { id: 'deepseek', kind: 'tool', name: { en: 'DeepSeek', zh: 'DeepSeek' } } };
      assert.ok(draw(walletOnly).includes(notReported), locale + ' keeps the usual missing-usage label');
      for (const failed of [timedOut, firstFailure]) {
        const html = draw(failed).replaceAll('&#39;', "'");
        assert.ok(html.includes(noRecord), locale + ' says there is no usage record');
        assert.ok(!html.includes(notReported) && !html.includes(cannotRead), locale + ' says nothing about the quota read');
      }
    }
  }
});

test('#2590 Quota and Usage agree on covered zero and missing history', () => {
  const member = { ...row, windows: [], display: { cells: [] }, account: { ...row.account, plan: {} } };
  const data = fixture();
  const zero = { state: 'measured', tokens: 0, unit: 'total' };
  const missing = { ...zero, state: 'not-reported' };
  data.history.subscriptions[0].usage = { today: zero, recent7d: missing, recent30d: missing };
  const blank = () => '';
  for (const [range, expected] of [['today', /<b[^>]*>0/], ['7d', /No record/], ['30d', /No record/]]) {
    const c = { appearance: { locale: 'en' }, local: name => name.en, text: key => key, range, model: { data }, rows: [member] };
    const quota = renderHomeUsage(c, true, now).column(member);
    const usage = usageHTML(data, [member], [member], undefined, [], now, now, range, 'en', blank, blank, blank).top;
    assert.match(quota, expected);
    assert.match(usage, range === 'today' ? /data-role="reading-number">0/ : expected);
    assert.doesNotMatch(usage, /Not reported/);
    assert.doesNotMatch(quota, /Not reported/, 'a ZCode range gap does not establish vendor capability');
  }
});

test('#2590 vendor caption is independent of range and quota read state', () => {
  const data = fixture();
  const blank = () => '';
  for (const id of ['zai', 'kiro']) for (const failed of [false, true]) for (const range of ['today', '7d', '30d']) {
    const member = { ...row, failed, row: { ...row.row, id }, account: { ...row.account, plan: {} } };
    const c = { appearance: { locale: 'en' }, range, model: { data }, rows: [member] };
    const quota = renderHomeUsage(c, true, now).column(member);
    const usage = usageHTML(data, [member], [member], undefined, [], now, now, range, 'en', blank, blank, blank).top;
    for (const surface of [quota, usage]) {
      assert.match(surface, /No record/);
      assert.equal(surface.includes('Not reported'), id === 'kiro');
    }
  }
});

// Usage · All: the lower half agrees with the rows above it. `today`, `recent7d` and `recent30d` share one reading.
const allRows = ['ZCode', 'Cursor'].map((name, index) => ({ id: 'account-' + index, windows: [], display: {}, consent: false,
  account: { subscriptionRef: 'account-' + index, plan: {} }, row: { id: ['zai', 'cursor'][index], name: { en: name, zh: name } } }));
const reading = (tokens, state = 'measured', unit = 'total') => ({ state, tokens, unit });
const binding = (subscriptionRef, tokens, source) => ({ subscriptionRef, source, state: subscriptionRef ? 'bound' : 'unbound',
  tokens: { total: tokens, output: tokens, complete: true }, pricedTokens: 0, costUsd: null, sessions: 1, reason: 'no-account' });
function allData(readings, bindings) {
  const window = bindings && { sessions: [], projects: [], subscriptionProjects: [], otherSessions: { count: 0 },
    otherProjects: { count: 0 }, bindings };
  // As the engine does: a reading in total tokens means the reply has cost buckets.
  const cost = readings.some(value => value.unit === 'total') ?
    { basis: 'api-list-price', currency: 'USD', daily: [], hourly: [], models: { today: [], recent7d: [], recent30d: [] } } : undefined;
  return { subscriptions: allRows.map(member => ({ subscriptionRef: member.id })), history: { coverage: 'local-history', cost,
    subscriptions: readings.map((value, index) => ({ subscriptionRef: allRows[index].id, sources: [{ source: 'source-' + index }],
      usage: { today: value, recent7d: value, recent30d: value } })),
    ...(window ? { usage: { today: window, recent7d: window, recent30d: window } } : {}) } };
}
const allUsage = (data, range, locale = 'en', instant = now, deliveredAt = now) =>
  usageHTML(data, allRows, allRows, undefined, [], instant, deliveredAt, range, locale, () => '', () => '', () => '');
// #2501: the conclusion line states the range and its total; what qualifies it stands grey beside it.
const heading = view => /<h2>(.*?) <small>/s.exec(view.lower)[1];
const qualifiers = view => /<h2>.*?<small>(.*?)<\/small><\/h2>/s.exec(view.lower)[1];
const rangeName = (range, locale = 'en') =>
  ({ en: { today: 'Today', '7d': '7 days', '30d': '30 days' }, 'zh-CN': { today: '今天', '7d': '7天', '30d': '30天' } })[locale][range];
// The visible date leaves out the year; the hover text keeps it.
function retainedDate(instant, locale) {
  const asOf = options => (locale === 'en' ? 'As of ' : '截至 ') + new Date(instant).toLocaleDateString(locale, options);
  return `<span data-role="te-usage-retained" title="${asOf({ year: 'numeric', month: 'short', day: 'numeric' })}">${
    asOf({ month: 'short', day: 'numeric' })}</span>`;
}
const rowSum = view => [...view.top.matchAll(/data-reading-value="(\d+)"/g)].reduce((sum, match) => sum + Number(match[1]), 0);
const noRecorded = /No recorded usage|没有用量记录/;
const noBreakdown = { en: /No time breakdown/, 'zh-CN': /没有时间明细/ };

test('#2590 Usage All totals readings that have no time buckets', () => {
  // Without bindings there is no unbound row; with them it counts as one more row.
  for (const [bindings, sum, total] of [[undefined, 8000, '8K'],
    [[binding('account-0', 8000, 'source-0'), binding(null, 1000, 'loose')], 9000, '9K']]) {
    const data = allData([reading(8000), reading(0)], bindings);
    for (const locale of ['en', 'zh-CN']) for (const range of ['today', '7d', '30d']) {
      const view = allUsage(data, range, locale);
      assert.equal(/usage:\w+:unbound:loose/.test(view.top), !!bindings);
      assert.equal(rowSum(view), sum);
      assert.equal(heading(view), rangeName(range, locale) + ' ' + total + (locale === 'en' ? ' tokens' : ' token'));
      assert.match(view.lower, noBreakdown[locale]);
      assert.doesNotMatch(view.lower, noRecorded);
    }
  }
});

test('D36 a zero hidden while waiting for history permission leaves Today incomplete', () => {
  const data = allData([reading(0), reading(500)]);
  data.history.providerHistory = [{ tool: allRows[0].row.id, availability: 'consent_required' }];
  for (const [locale, expected] of [['en', 'Today 500 tokens · Incomplete'], ['zh-CN', '今天 500 token · 不完整']]) {
    const view = allUsage(data, 'today', locale);
    assert.match(view.top, /Waiting for consent|等你同意/);
    assert.equal(heading(view), expected);
    assert.doesNotMatch(view.top, /% of total|占 /);
  }
});

test('D36 unattributed use completes Today without giving either account a share', () => {
  const data = allData([reading(0), reading(0)], [binding(null, 9000, 'source-0')]);
  const [first, second] = data.history.subscriptions;
  second.sources = first.sources;
  const twins = [allRows[0], { ...allRows[1], row: allRows[0].row }];
  const render = locale => usageHTML(data, twins, twins, undefined, [], now, now, 'today', locale, () => '', () => '', () => '');
  for (const [locale, expected] of [['en', 'Today 9K tokens'], ['zh-CN', '今天 9K token']]) {
    const view = render(locale);
    assert.equal(rowSum(view), 9000);
    assert.equal(heading(view), expected);
    assert.doesNotMatch(view.top, /% of total|占 /);
    assert.match(view.top, /te-usage-unbound/);
  }
  first.usage.today = reading(0, 'not-reported');
  data.history.usage.today.bindings.push(binding(first.subscriptionRef, 500, 'source-0'));
  for (const [locale, expected] of [['en', 'Today 9K tokens · Incomplete'], ['zh-CN', '今天 9K token · 不完整']]) {
    const view = render(locale);
    assert.equal(heading(view), expected);
    assert.doesNotMatch(view.top, /% of total|占 /);
  }
});

test('#2590 Usage All shows a total of zero when every reading is a measured zero', () => {
  for (const unit of ['total', 'output']) {
    const data = allData([reading(0, 'measured', unit), reading(0, 'measured', unit)]);
    for (const range of ['today', '7d', '30d']) {
      const view = allUsage(data, range);
      assert.equal(rowSum(view), 0);
      assert.equal([...view.top.matchAll(/data-reading-value="0"/g)].length, 2);
      assert.equal(heading(view), rangeName(range) + (unit === 'total' ? ' 0 tokens' : ' 0 output tokens'));
      assert.match(view.labels, unit === 'total' ? />tokens</ : />output tokens</);
      // #2512: a measured zero is a complete breakdown of nothing, so its zero bars are drawn.
      assert.match(view.lower, /te-usage-bars/);
      // Neither sentence stands in for the chart; a future slot's hover text may still say it has no record.
      assert.doesNotMatch(view.lower, /<p class="te-muted">/);
    }
  }
});

test('#2590 Usage All leaves a missing row with bound observations out of its total', () => {
  const data = allData([reading(0, 'not-reported'), reading(8000)],
    [binding('account-0', 5000, 'source-0'), binding('account-1', 8000, 'source-1'), binding(null, 1000, 'loose')]);
  for (const range of ['today', '7d', '30d']) {
    const view = allUsage(data, range);
    assert.match(view.top, /No record/);
    assert.equal(rowSum(view), 9000);
    assert.equal(heading(view), rangeName(range) + ' 9K tokens · Incomplete');
    assert.doesNotMatch(view.top, /% of total/);
    assert.doesNotMatch(view.lower, noRecorded);
  }
});

for (const [scenario, tokens, recordingSince] of [
  ['no known start', 5000, undefined],
  ['history starting 90 days earlier', 5000, new Date(2026, 11, 17 - 90, 12).toISOString()],
  ['one session with zero tokens', 0, undefined],
]) {
  test(`#3642 Usage All with ${scenario} and no total reports missing figures`, () => {
    const data = allData([reading(0, 'not-reported'), reading(0, 'not-reported')],
      [binding('account-0', tokens, 'source-0')]);
    data.history.recordingSince = recordingSince;
    for (const range of ['today', '7d', '30d']) {
      for (const [locale, message] of [['en', /No figures to total yet/], ['zh-CN', /还没有能加总的数据/]]) {
        const view = allUsage(data, range, locale);
        assert.equal(heading(view), rangeName(range, locale));
        assert.equal(rowSum(view), 0);
        assert.doesNotMatch(view.top + view.lower, noRecorded);
        assert.match(view.lower, message);
      }
    }
  });
}

test('#2590 retained Usage figures carry their delivery date', () => {
  const delivered = new Date(2026, 10, 4, 12).getTime(), nextDay = new Date(2026, 10, 5, 12).getTime();
  for (const tokens of [8000, 0]) for (const locale of ['en', 'zh-CN']) for (const range of ['7d', '30d']) {
    const data = allData([reading(tokens), reading(0)]);
    const view = allUsage(data, range, locale, nextDay, delivered);
    assert.match(view.top, /data-role="reading-number">0/);
    assert.equal(heading(view), rangeName(range, locale) + (tokens ? ' 8K ' : ' 0 ') + (locale === 'en' ? 'tokens' : 'token'));
    assert.ok(qualifiers(view).includes(retainedDate(delivered, locale)));
    const unknown = allUsage(data, range, locale, nextDay, NaN);
    assert.doesNotMatch(unknown.top, /data-reading=/, 'no figure without a known delivery day');
    assert.equal(heading(unknown), rangeName(range, locale), 'no total without a known delivery day');
    assert.doesNotMatch(qualifiers(unknown), /\d|te-usage-retained/);
  }
  // A selected account can list model figures without any total.
  const view = usageHTML(fixture(), [row], [row], row, [], nextDay, delivered, '30d', 'en', () => '', () => '', () => '');
  assert.match(view.top, /data-role="reading-number">1\.9/);
  assert.ok(qualifiers(view).includes(retainedDate(delivered, 'en')));
});

test('#2590 a bound zero-output observation never keeps a total-token figure under output tokens', async () => {
  const { subscriptionUsageTotals } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
  const observed = (ref, total, output, complete = true) => ({ ...binding(ref, total, ref), tokens: { total, output, complete } });
  const column = (data, locale, range) => renderHomeUsage({ appearance: { locale }, range, model: { data }, rows: allRows },
    true, now).column(allRows[0]);
  // The second subscription's incomplete counts switch the whole page to output tokens. The first had input only,
  // whether or not its range summary counted it.
  for (const summary of [1000, 0]) {
    const data = allData([reading(summary), reading(500)],
      [observed('account-0', 1000, 0), observed('account-1', 500, 500, false)]);
    for (const [range, key] of [['today', 'today'], ['7d', '7d'], ['30d', '30d']]) {
      const value = subscriptionUsageTotals(data, allRows, range, now, 'en', true).get('account-0');
      assert.deepEqual([value.tokens, value.unit], [0, 'output']);
      const view = allUsage(data, key);
      assert.match(view.top, /data-reading-value="0" data-reading-unit="output:"/);
      assert.equal(rowSum(view), 500);
      assert.equal(heading(view), rangeName(key) + ' 500 output tokens');
      for (const [locale, unit, unused] of [['en', 'output', /None on this Mac/], ['zh-CN', '输出', /本机未用/]]) {
        assert.ok(column(data, locale, range).includes(`>0 <sup>${unit}</sup>`));
        assert.doesNotMatch(column(data, locale, range), unused, 'input tokens were used');
      }
    }
  }
  // With nothing observed at all, the zero still says so.
  const idle = allData([reading(0), reading(500)], [observed('account-0', 0, 0), observed('account-1', 500, 500, false)]);
  assert.match(column(idle, 'en', '7d'), /None on this Mac/);
});
