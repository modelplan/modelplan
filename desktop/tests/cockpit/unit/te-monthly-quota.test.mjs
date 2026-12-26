// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { quotaTimeline } from '../quota-display-fixture.mjs';

linkCompiledStudy();
const { displayedWindow, longColumn, monthlyOnly, monthlyQuota, quotaCells, quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { quotaRowsHTML, value, windowRow } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const { glanceConclusion, quotaEvents } = await import('../../../cockpit/.tmp/compiled/src/skins/te/glance.js');
const { teBackIn, teLongColumn } = await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');

const now = Date.parse('2026-11-04T12:00:00Z'), HOUR = 3_600_000, DAY = 24 * HOUR;
const at = ms => new Date(now + ms).toISOString();
const shapes = {
  session: ['session', 18_000, 'main', '5 hours', '5 小时'], weekly: ['weekly', 604_800, 'main', 'Weekly', '每周'],
  monthly: ['monthly', 2_592_000, 'main', 'Monthly', '每月'], mcp: ['monthly', 2_592_000, 'mcp', 'MCP', 'MCP'],
};
/** The windows as Go sends them: the MCP count has the main pool too. */
function win(kind, remainingPercent, reset, extra = {}) {
  const [role, durationSeconds, limitKey, en, zh] = shapes[kind];
  return { id: kind, role, durationSeconds, limitKey, poolKey: 'main', label: { en, zh }, resetMode: 'fixed', remainingPercent,
    resetsAt: reset === null ? null : at(reset), current: true, observedAt: at(-60_000), validUntil: at(HOUR), ...extra };
}
function member(id, windows, runsOut = {}, reading = {}) {
  const forecasts = Object.entries(runsOut).map(([windowId, ms]) => ({ windowId, basis: 'recent-rate', runsOutAt: at(ms) }));
  const account = { subscriptionRef: id, kind: 'subscription', valueState: 'current', observedAt: at(-60_000), freshUntil: at(HOUR),
    plan: { id: 'pro', name: { en: 'Pro', zh: 'Pro' } }, windows, ...reading };
  const row = { id, state: 'fresh', consent: 'allowed', reason: { code: 'ok' }, name: { en: id, zh: id }, surfaces: ['dock'] };
  return { ...row, accounts: [{ ...account, quotaDisplay: quotaTimeline(row, account, forecasts, now) }] };
}
const rowsOf = (...members) => quotaRows({ projection: { rows: members }, subscriptions: [] }, now);
const glance = (rows, locale, details = {}) => ({
  appearance: { locale }, local: text => locale === 'en' ? text.en : text.zh, text: key => key, since: String,
  tapeOffset: 0, glance: true, page: 0, rows, model: { data: { details, projection: { rows: [] } }, now },
});
const line = (rows, locale, details, selected) => glanceConclusion(glance(rows, locale, details), selected, rows, now)
  .match(/<h2[^>]*>(.*?)<\/h2>/s)[1].replace(/<i .*?<\/i>/, '').replace(/<[^>]+>/g, '');

test('a monthly quota and the MCP call count are told apart by role and limitKey', () => {
  assert.equal(monthlyQuota(win('monthly', 50, DAY)), true);
  assert.equal(monthlyQuota(win('mcp', 50, DAY)), false);
  assert.equal(monthlyQuota(win('weekly', 50, DAY)), false);
});

test('the MCP count is never the main number or the second column, not even as the tightest or used up', () => {
  for (const left of [3, 0]) {
    const zcode = member('zai', [win('session', 80, HOUR), win('weekly', 60, 3 * DAY), win('mcp', left, 9 * DAY)]);
    // The engine itself names the count: without the shared rule this row would show it.
    assert.equal(zcode.accounts[0].quotaDisplay[0].limitingWindowId, 'mcp');
    const [row] = rowsOf(zcode);
    assert.equal(displayedWindow(row).wire.id, 'weekly');
    assert.deepEqual(quotaCells(row).fields.map(window => window?.wire.id), ['session', 'weekly']);
    assert.equal(quotaCells(row).tightest.wire.id, 'weekly');
    assert.equal(row.display.available, true);
    assert.equal(row.display.state, 'normal');
    assert.equal(row.windows.length, 3, 'the count stays in the list of its own page');
    assert.equal(quotaEvents(glance([row], 'en'), [row], now).allBlocked, false);
    assert.equal(line([row], 'en'), 'Nothing looks set to run out early');
    assert.equal(line([row], 'zh-CN'), '还看不出会提前用完');
  }
});

test('an exhausted week still stops a subscription whose MCP count is left or used up', () => {
  for (const left of [40, 0]) {
    const [row] = rowsOf(member('zai', [win('session', 80, HOUR), win('weekly', 0, 3 * DAY), win('mcp', left, 9 * DAY)]));
    assert.equal(displayedWindow(row).wire.id, 'weekly');
    assert.equal(row.display.available, false);
    assert.equal(row.display.state, 'used_up');
    assert.match(line([row], 'en'), /^None available · zai back /);
  }
});

test('a subscription with only an MCP count has no number of its own', () => {
  for (const left of [40, 0]) {
    const [row] = rowsOf(member('zai', [win('mcp', left, 9 * DAY)]));
    assert.equal(displayedWindow(row), undefined);
    assert.deepEqual(quotaCells(row).fields, [undefined, undefined]);
    assert.equal(monthlyOnly(row), false);
    // Neither available nor used up: the count says nothing about the plan.
    assert.deepEqual([row.display.available, row.display.readingUsable, row.display.state], [false, false, 'normal']);
    assert.equal(line([row], 'en'), 'No known changes in the next 7 days');
  }
});

test('week and month in one subscription: the one that blocks first is written', () => {
  const second = (windows, runsOut) => quotaCells(rowsOf(member('kimi', windows, runsOut))[0]).fields[1].wire.id;
  assert.equal(second([win('weekly', 60, 3 * DAY), win('monthly', 20, 9 * DAY)]), 'monthly');
  assert.equal(second([win('weekly', 20, 3 * DAY), win('monthly', 60, 9 * DAY)]), 'weekly');
  assert.equal(second([win('weekly', 20, 3 * DAY), win('monthly', 60, 9 * DAY)], { monthly: DAY }), 'monthly');
  assert.equal(second([win('weekly', 0, 3 * DAY), win('monthly', 5, 9 * DAY)]), 'weekly');
  // Both used up: usable again only when the later one is back. An unknown time is later than any known one.
  assert.equal(second([win('weekly', 0, 3 * DAY), win('monthly', 0, 9 * DAY)]), 'monthly');
  assert.equal(second([win('weekly', 0, 9 * DAY), win('monthly', 0, 3 * DAY)]), 'weekly');
  assert.equal(second([win('weekly', 0, 3 * DAY), win('monthly', 0, null)]), 'monthly');
});

test('the second column is called week, month or both, in English and Chinese', () => {
  const [week, month, count] = rowsOf(member('codex', [win('weekly', 60, DAY)]), member('kimi', [win('monthly', 60, DAY)]),
    member('zai', [win('weekly', 60, DAY), win('mcp', 1, DAY)]));
  assert.equal(longColumn([week, count]), 'week');
  assert.equal(longColumn([month]), 'month');
  assert.equal(longColumn([week, month]), 'both');
  assert.equal(longColumn([]), 'week');
  assert.deepEqual(Object.values(teLongColumn.en), ['Week', 'Month', 'Week / Month', 'mo']);
  assert.deepEqual(Object.values(teLongColumn['zh-CN']), ['周', '月', '周 / 月', '月']);
});

test('a monthly quota is always called month; two in one subscription keep the names that tell them apart', () => {
  const names = windows => rowsOf(member('kiro', windows))[0].windows.map(window => window.wire.label.zh);
  assert.deepEqual(names([win('weekly', 60, DAY), win('monthly', 60, DAY), win('mcp', 60, DAY)]), ['每周', '月', 'MCP']);
  assert.deepEqual(names([win('monthly', 60, DAY, { limitKey: 'kiro_credits', label: { en: 'Credit', zh: '积分' } }),
    win('monthly', 60, DAY, { id: 'agent', limitKey: 'kiro_agentic_requests', label: { en: 'Agent', zh: '智能体' } })]), ['积分', '智能体']);
});

test('Glance order: a run-out before its reset, then what comes back, then a published reset, then no known change', () => {
  const healthy = member('claude', [win('session', 90, HOUR), win('weekly', 70, 2 * DAY)]);
  const back = member('zai', [win('weekly', 0, DAY)]);
  const out = member('codex', [win('weekly', 40, 5 * DAY)], { weekly: 3 * DAY });
  const announced = { resetEvents: [{ id: 'r', rowId: 'claude', kind: 'direct_reset', status: 'announced', publishedAt: at(-HOUR), expiresAt: at(6 * DAY),
    schedule: { from: at(2 * HOUR), through: at(2 * HOUR), precision: 'deadline' }, source: { kind: 'publication' } }] };
  const expected = {
    en: [/^At this pace, codex weekly runs out ~[^(]+$/, /^zai back /, /^claude announced reset .+\(unconfirmed\)$/, /^Nothing looks set to run out early$/],
    'zh-CN': [/^按当前速度，codex 每周额度约 .+ 用完$/, /^zai .+ 恢复$/, /^claude 官方公告 .+ 重置（待确认）$/, /^还看不出会提前用完$/],
  };
  for (const [locale, [first, second, third, last]] of Object.entries(expected)) {
    // Each later one is nearer in time than the one before it, so only the order can put it behind.
    assert.match(line(rowsOf(healthy, back, out), locale, announced), first);
    assert.match(line(rowsOf(healthy, back), locale, announced), second);
    assert.match(line(rowsOf(healthy), locale, announced), third);
    assert.match(line(rowsOf(healthy), locale), last);
  }
});

test('with only monthly quotas the Glance looks 30 days ahead, otherwise seven', () => {
  const month = member('kimi', [win('monthly', 0, 12 * DAY)]), open = member('gemini', [win('monthly', 40, 20 * DAY)]);
  const range = rows => glanceConclusion(glance(rows, 'en'), undefined, rows, now).match(/data-range="(\w+)"/)[1];
  const only = rowsOf(month, open), mixed = rowsOf(month, open, member('codex', [win('weekly', 60, 2 * DAY)]));
  assert.equal(range(only), '30d');
  assert.match(line(only, 'en'), /^kimi back /);
  assert.match(line(only, 'zh-CN'), /^kimi .+ 恢复$/);
  // The month's reset is inside the 30 days: something is known to change, and no run-out before it.
  assert.equal(line(rowsOf(open), 'en'), 'Nothing looks set to run out early');
  assert.equal(line(rowsOf(open), 'zh-CN'), '还看不出会提前用完');
  // With no reset in the range the old words stay.
  const far = rowsOf(member('gemini', [win('monthly', 40, 40 * DAY)]));
  assert.equal(line(far, 'en'), 'No known changes in the next 30 days');
  assert.equal(line(far, 'zh-CN'), '30天内没有已知变化');
  assert.equal(range(mixed), '7d');
  assert.equal(line(mixed, 'en'), 'Nothing looks set to run out early');
});

// Review of #2733: the strip draws seven days, a monthly run-out is often further away than that.
const far = () => member('kimi', [win('monthly', 40, 20 * DAY)], { monthly: 10 * DAY });
const weekOnPace = () => member('codex', [win('weekly', 70, 2 * DAY)]);
const onPaceWeek = { forecasts: [{ source: 'codex', subscriptionRef: 'codex', windowId: 'weekly', pace: 'on_track', basis: 'cycle-average', runsOutAt: null }] };
const rest = html => html.match(/data-role="glance-lanes-rest">(.*?)<\/p>/s)?.[1];

test('a monthly run-out beyond the strip’s seven days is the conclusion, not "no early run-out"', () => {
  for (const [locale, sentence] of [['en', /^At this pace, kimi monthly runs out ~[^(]+$/], ['zh-CN', /^按当前速度，kimi 月额度约 .+ 用完$/]]) {
    const rows = rowsOf(weekOnPace(), far());
    assert.match(line(rows, locale, onPaceWeek), sentence);
    // A run-out comes before what comes back, however much nearer that is.
    assert.match(line(rowsOf(member('zai', [win('weekly', 0, DAY)]), far()), locale), sentence);
  }
});

test('one subscription with a week and a month says when the month runs out', () => {
  const rows = rowsOf(member('kimi', [win('weekly', 60, 2 * DAY), win('monthly', 40, 20 * DAY)], { monthly: 10 * DAY }));
  for (const [locale, sentence] of [['en', /^At this pace, monthly runs out ~[^(]+$/], ['zh-CN', /^按当前速度，月额度约 .+ 用完$/]]) {
    assert.match(line(rows, locale, {}, rows[0]), sentence);
  }
});

test('from five rows, a run-out without a lane limits the line about the others to seven days', () => {
  const others = ['a', 'b', 'c', 'd'].map(id => member(id, [win('weekly', 60, 2 * DAY)]));
  const rows = rowsOf(...others, far()), without = rowsOf(...others, member('kimi', [win('monthly', 40, 20 * DAY)]));
  // A run-out inside the seven days has a lane, which shows it.
  const near = rowsOf(...others, member('kimi', [win('monthly', 40, 20 * DAY)], { monthly: 3 * DAY }));
  for (const [locale, name, limited, unlimited] of [
    ['en', /^At this pace, kimi monthly runs out /, 'No early run-out known in 7 days for the other 2', 'No early run-out known for the other 2'],
    ['zh-CN', /^按当前速度，kimi 月额度约 /, '其余 2 个看不出 7 天内会提前用完', '其余 2 个看不出会提前用完'],
  ]) {
    const html = glanceConclusion(glance(rows, locale), undefined, rows, now);
    assert.match(line(rows, locale), name);
    // The forecast subscription is one of the two without a lane.
    assert.equal(html.split('data-role="tape-lane"').length - 1, 3);
    assert.doesNotMatch(html, /data-role="tape-lane" role="group" aria-label="kimi"/);
    assert.equal(rest(html), limited);
    // Without a forecast, or with one the strip can show, the line stays as it was.
    for (const members of [without, near]) assert.equal(rest(glanceConclusion(glance(members, locale), undefined, members, now)), unlimited);
  }
});

test('the dense rows never write a waiting time shorter than it is', () => {
  const MINUTE = HOUR / 60;
  for (const [wait, en, zh] of [[1, '1m', '1分'], [59 * MINUTE + 30_000, '1h', '1时'], [HOUR, '1h', '1时'], [85 * MINUTE, '2h', '2时'],
    [23 * HOUR + 1, '1d', '1天'], [24 * HOUR, '1d', '1天'], [24 * HOUR + MINUTE, '2d', '2天'], [35 * HOUR, '2d', '2天']]) {
    assert.deepEqual(teBackIn('en', wait, true), ['in ' + en, en], `en ${wait}`);
    assert.deepEqual(teBackIn('zh-CN', wait, true), [zh + '后', zh], `zh ${wait}`);
  }
  assert.deepEqual(teBackIn('en', NaN, false), ['in ?', '?']);
});


// #2866 meets #2607: the engine never gives a one-time grant a column, also where this page picks the column again.
test('a one-time grant does not take the column of a used-up month that runs over', () => {
  const grant = { ...win('weekly', 10, null), id: 'bonus', role: 'other', durationSeconds: null, poolKey: 'other', limitKey: 'other',
    resetMode: 'unknown', expiresAt: at(5 * DAY), label: { en: 'Bonus', zh: '赠送' } };
  const kiro = member('kiro', [win('monthly', 0, 9 * DAY, { full: true }), grant]);
  // What the engine sends: the month keeps the column.
  for (const entry of kiro.accounts[0].quotaDisplay) entry.cells = [{}, { windowId: 'monthly' }];
  const [row] = rowsOf(kiro);
  assert.equal(quotaCells(row).fields[1].wire.id, 'monthly');
  assert.equal(longColumn([row]), 'month');
});

test('the Deck shows the MCP calls left in both languages and keeps the percentage for old readings', () => {
  for (const [locale, wording] of [['en', 'MCP: 3 left'], ['zh-CN', 'MCP 剩 3 次']]) {
    const render = extra => {
      const rows = rowsOf(member('zai', [win('mcp', 30, DAY, extra)]));
      const c = { ...glance(rows, locale), glance: false };
      return windowRow(c, rows[0].windows[0], rows[0], now);
    };
    assert.ok(render({ mcpRemaining: 3 }).includes(wording));
    assert.ok(render({ mcpRemaining: 0 }).includes(wording.replace('3', '0')));
    const old = render({});
    assert.match(old, /30<sup>%<\/sup>/);
    assert.doesNotMatch(old, /MCP:|MCP 剩/);
  }
});

/** The Deck's window row of an MCP count with 30% and 3 calls left, as the page holds it. */
function mcpRow(locale, { extra = {}, reading = {}, runsOut, ahead = 0 } = {}) {
  // The five hours are tighter than the count, so an old count's window does not make the whole subscription old.
  const windows = [win('session', 10, 3 * HOUR), win('mcp', 30, DAY, { mcpRemaining: 3, ...extra })];
  const rows = rowsOf(member('zai', windows, runsOut, reading));
  const c = { ...glance(rows, locale), glance: false, tapeOffset: ahead, tapeReadingAt: ahead ? now + ahead : null, shortTime: clock };
  return windowRow(c, rows[0].windows[1], rows[0], now);
}
const clock = at => new Date(at).toISOString().slice(11, 16);

test('an old or kept MCP count is greyed like its percentage, a fresh one is not (#3028)', () => {
  const earlier = at(-12 * 60_000);
  for (const [locale, wording] of [['en', 'MCP: 3 left'], ['zh-CN', 'MCP 剩 3 次']]) {
    assert.ok(mcpRow(locale).includes(`<b>${wording}</b>`), locale);
    for (const [state, options] of Object.entries({
      'only the MCP window is old': { extra: { observedAt: earlier, current: false } },
      'the reading is old': { extra: { observedAt: earlier }, reading: { observedAt: earlier, freshUntil: at(-60_000) } },
      'kept after a failed read': { reading: { valueState: 'retained', lastFailure: { code: 'network', at: at(-30_000) } } },
    })) assert.ok(mcpRow(locale, options).includes(`<b><span class="te-muted">${wording}</span></b>`), `${locale}: ${state}`);
  }
});

test('a kept MCP count says when it was read, by the time today and by the date before (#3028)', () => {
  const line = html => html.match(/<small class="te-kept-line">(.*?)<\/small>/)?.[1];
  for (const [locale, today, before] of [
    ['en', 'No current reading · read 11:48', 'No current reading · read 11/3'],
    ['zh-CN', '没有当前读数 · 11:48 读到', '没有当前读数 · 11/3 读到'],
  ]) {
    for (const [ago, words] of [[12 * 60_000, today], [26 * HOUR, before]]) {
      assert.equal(line(mcpRow(locale, { extra: { observedAt: at(-ago), current: false } })), words);
    }
    // Without a count the row has no old figure in its name, and the line stays as it was.
    assert.equal(line(mcpRow(locale, { extra: { observedAt: at(-12 * 60_000), current: false, mcpRemaining: undefined } })),
      today.split(' · ')[0]);
  }
});

test('a labelled value cell keeps the plain MCP name, on the Deck and on the Glance (#3028)', () => {
  const rows = rowsOf(member('zai', [win('mcp', 30, DAY, { mcpRemaining: 3 })]));
  for (const locale of ['en', 'zh-CN']) for (const onGlance of [false, true]) {
    const c = { ...glance(rows, locale), glance: onGlance, shortTime: clock };
    const cell = value(c, rows[0].windows[0], rows[0], now, true, false, '', true);
    assert.match(cell, /MCP/);
    assert.doesNotMatch(cell, /left|剩/, `${locale} ${onGlance ? 'Glance' : 'Deck'}`);
  }
});

test('the Glance writes no MCP count, with one subscription or several, also without token readings (#3028)', () => {
  const tokens = left => [win('session', left, HOUR), win('weekly', left, 3 * DAY)];
  const count = win('mcp', 30, 9 * DAY, { mcpRemaining: 3 });
  const others = ['codex', 'claude', 'cursor', 'gemini'].map(id => member(id, tokens(60)));
  for (const [shape, windows] of [['with token readings', [...tokens(80), count]], ['token windows without a value', [...tokens(null), count]],
    ['the count alone', [count]]]) {
    const zcode = member('zai', windows);
    // One subscription, two to four rows, and the dense rows from five on.
    for (const members of [[zcode], [zcode, others[0]], [zcode, ...others]]) {
      const rows = rowsOf(...members);
      for (const locale of ['en', 'zh-CN']) {
        const c = { ...glance(rows, locale), model: undefined, range: '7d', shortTime: clock };
        const html = quotaRowsHTML(c, undefined, rows.slice(0, 4), now, true);
        const where = `${shape}, ${members.length} subscriptions, ${locale}`;
        assert.match(html, /zai/, where);
        assert.doesNotMatch(html, /MCP: \d|MCP 剩|left|剩/, where);
      }
    }
  }
});

test('a preview that projects another allowance leaves the MCP count out (#3028)', () => {
  for (const [locale, wording] of [['en', 'MCP: 3 left'], ['zh-CN', 'MCP 剩 3 次']]) {
    // Without a forecast the preview shows the observed 30%, so the count still belongs to it.
    const same = mcpRow(locale, { ahead: 2 * HOUR });
    assert.match(same, /30<sup>%<\/sup>/);
    assert.ok(same.includes(wording), locale);
    // Halfway to the run-out, at it and past it: 3 calls left would contradict each of these readings.
    for (const ahead of [HOUR / 2, HOUR, 2 * HOUR]) {
      const projected = mcpRow(locale, { runsOut: { mcp: HOUR }, ahead });
      assert.doesNotMatch(projected, /30<sup>%<\/sup>/);
      assert.ok(projected.includes('<b>MCP</b>'), `${locale} ${ahead}`);
    }
  }
});
