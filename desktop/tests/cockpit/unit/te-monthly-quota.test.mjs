// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { quotaTimeline } from '../quota-display-fixture.mjs';
import { loadScenes } from '../../../../scripts/surfaces/load.mjs';

linkCompiledStudy();
const { displayedWindow, longColumn, monthlyOnly, monthlyQuota, quotaCells, quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { quotaRowsHTML, value, windowRow, conclusions } = await import('../quota-page-fixture.mjs');
const { quotaEvents } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-events.js');
const { tapeConclusion } = await import('../../../cockpit/.tmp/compiled/src/display/events.js');
const { teLongColumn } = await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');
const { projectWindow } = await import('../../../cockpit/.tmp/compiled/src/display/quota-rows.js');
const { tapeHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const { gapCoverage } = await import('../../../cockpit/.tmp/compiled/src/display/quota-preview.js');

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
const surface = rows => ({ rows, model: { data: { details: {}, projection: { rows: [] } }, now } });
const clock = at => new Date(at).toISOString().slice(11, 16);
/** The Deck page's own context, as far as these renderers read it. */
const deck = (rows, locale) => ({
  ...surface(rows), appearance: { locale }, local: text => locale === 'en' ? text.en : text.zh, text: key => key, since: String,
  tapeOffset: 0, page: 0, shortTime: clock,
});
function monthlyMember(usedCredits, windows = [], state = 'normal', failure) {
  const monthly = win('monthly', null, HOUR, { limitKey: 'credits', usedCredits });
  const source = member('workspace', [...windows, monthly], {}, failure ? { valueState: 'retained', lastFailure: {
    code: failure, at: at(-30_000),
  } } : {});
  const account = source.accounts[0];
  account.plan.name = { en: 'Pro 200', zh: 'Pro 200' };
  const verdict = account.quotaDisplay[0];
  verdict.state = state;
  verdict.windows.push({ id: 'monthly', state });
  return rowsOf(source)[0];
}

test('monthly usage keeps the plan and banked resets beside the five hours and week', () => {
  const row = monthlyMember(12.5, [win('session', 65, HOUR), win('weekly', 75, DAY)]);
  row.reserve = { count: 1, expiries: [] };
  for (const locale of ['en', 'zh-CN']) {
    const c = { ...deck([row], locale), model: undefined, range: '7d' };
    const html = quotaRowsHTML(c, undefined, [row], now, true);
    assert.match(html, /Pro 200 · (1 spare reset|可重置 1 次)/);
    assert.match(html, /65<sup>%/);
    assert.match(html, /75<sup>%/);
    assert.match(html, /12\.5 credits this month|本月 12\.5 点数/);
    assert.doesNotMatch(html, /Pro 200 · 12\.5/);
  }
});

test('a reused capture field on a percentage window cannot displace its plan, pace or reading', () => {
  const source = member('workspace', [
    win('session', 10, HOUR, { usedCredits: 42.5 }),
    win('weekly', 79, DAY, { usedCredits: 42.5 }),
    win('monthly', 30, DAY, { limitKey: 'credits', usedCredits: 42.5 }),
  ]);
  const [row] = rowsOf(source);
  const c = { ...deck([row], 'en'), model: undefined, range: '7d' };
  assert.match(quotaRowsHTML(c, undefined, [row], now, true), /Pro/);
  assert.doesNotMatch(quotaRowsHTML(c, undefined, [row], now, true), /credits this month/);
  for (const window of row.windows) {
    assert.equal(window.wire.usedCredits, undefined);
    assert.match(windowRow(c, window, row, now), /<sup>%/);
  }
});

test('monthly usage keeps the muted amount, last good read and sign-in question in All', () => {
  for (const [state, code] of [['stale', undefined], ['stale', 'network'], ['failed', 'http_401']]) {
    const row = monthlyMember(1, [], state, code);
    for (const locale of ['en', 'zh-CN']) {
      const c = { ...deck([row], locale), model: undefined, range: '7d' };
      const html = quotaRowsHTML(c, undefined, [row], now, true);
      assert.match(html, /te-monthly-credits te-muted/);
      assert.match(html, /1 credit this month|本月 1 点数/);
      assert.match(html, /No limit reported|未报告上限/);
      assert.equal(html.includes('?'), state === 'failed');
      if (code) assert.match(html, /11:59/);
      assert.doesNotMatch(html, /te-bar|<sup>%/);
    }
  }
});

test('the single page and All use the card credit amounts until reset in both languages', () => {
  for (const [number, amount] of [[0, '0'], [1, '1'], [19614.375, '19,614']]) {
    const row = monthlyMember(number);
    for (const locale of ['en', 'zh-CN']) {
      const c = { ...deck([row], locale), model: undefined, range: '7d', readingOffset: 0 };
      const unit = number === 1 ? 'credit' : 'credits';
      const overview = locale === 'en' ? `${amount} ${unit} this month` : `本月 ${amount} 点数`;
      assert.ok(quotaRowsHTML(c, undefined, [row], now, true).includes(overview));
      const current = projectWindow(c, row.windows[0], row, now, false);
      assert.equal(current.note, locale === 'en' ? `${amount} ${unit} used` : `已用 ${amount} 点数`);
      assert.equal(current.reading, undefined);
      c.readingOffset = HOUR;
      assert.doesNotMatch(projectWindow(c, row.windows[0], row, now, false).note, /credits? used|点数/);
    }
  }
});

test('monthly usage alone is neutral for the availability heading and the time strip', () => {
  const row = monthlyMember(1);
  const blocked = rowsOf(member('blocked', [win('weekly', 0, DAY)]))[0];
  assert.equal(quotaEvents(surface([row]), [row], now).allBlocked, false);
  assert.equal(quotaEvents(surface([row, blocked]), [row, blocked], now).allBlocked, true);
  for (const locale of ['en', 'zh-CN']) {
    const c = { ...deck([row], locale), models: [], model: undefined, range: '7d', scope: 'all' };
    assert.match(conclusions(c, undefined, [row], now, false), /No limit reported|未报告上限/);
  }
});

test('current and retained monthly amounts leave the lane empty on All and on one subscription', () => {
  for (const [state, failure] of [['normal'], ['stale'], ['stale', 'network'], ['failed', 'http_401']]) {
    const row = monthlyMember(12.5, [], state, failure);
    for (const locale of ['en', 'zh-CN']) {
      const c = { ...deck([row], locale), model: undefined, range: '30d' };
      for (const selected of [undefined, row]) {
        const strip = tapeHTML(surface([row]).model.data, [row], selected, now, '30d', locale, c.local);
        assert.match(strip, /class="te-tape-track"/);
        assert.doesNotMatch(strip, /te-tape-retained|<rect |te-tape-unread/, state);
      }
      if (state === 'stale' && !failure) {
        assert.match(quotaRowsHTML(c, undefined, [row], now, true), /1 ago|1.*前/);
      }
    }
  }
});

test('expired allowances leave the monthly amount and the expiry notice on both Deck views', () => {
  const row = monthlyMember(12.5, [], 'stale');
  row.display.availabilityNotice = {
    priority: 3, showWithAvailable: true, heading: { en: 'Readings are out of date', zh: '读数已过期' },
  };
  for (const locale of ['en', 'zh-CN']) {
    const c = { ...deck([row], locale), models: [], model: undefined, range: '7d', scope: 'all' };
    for (const selected of [undefined, row]) {
      const html = quotaRowsHTML(c, selected, [row], now, true) + conclusions(c, selected, [row], now, false);
      assert.match(html, /12\.5/);
      assert.match(html, locale === 'en' ? /out of date/ : /读数已?过期/);
      assert.doesNotMatch(html, /No limit reported|未报告上限/);
    }
  }
});

test('an uncapped amount does not hide that the week beside it covers a gap', () => {
  const covering = monthlyMember(12.5, [win('weekly', 80, 3 * DAY)]);
  covering.windows.find(window => window.wire.id === 'weekly').pace = 'on_track';
  const [blocked] = rowsOf(member('blocked', [win('weekly', 0, DAY)]));
  const coverage = gapCoverage([blocked, covering], blocked, blocked.windows[0], now, now, null);
  assert.deepEqual(coverage.ordered, [covering]);
  assert.equal(coverage.unknown, false);
});

test('a monthly quota and the MCP call count are told apart by role and limitKey', () => {
  assert.equal(monthlyQuota(win('monthly', 50, DAY)), true);
  assert.equal(monthlyQuota(win('mcp', 50, DAY)), false);
  assert.equal(monthlyQuota(win('weekly', 50, DAY)), false);
});

test('the MCP count is never the main number or the second column, not even as the tightest or used up', () => {
  for (const left of [3, 0]) {
    const zcode = member('zai', [win('session', 80, HOUR), win('weekly', 60, 3 * DAY), win('mcp', left, 9 * DAY)]);
    assert.equal(zcode.accounts[0].quotaDisplay[0].limitingWindowId, 'weekly');
    const [row] = rowsOf(zcode);
    assert.equal(displayedWindow(row).wire.id, 'weekly');
    assert.deepEqual(quotaCells(row).fields.map(window => window?.wire.id), ['session', 'weekly']);
    assert.equal(quotaCells(row).tightest.wire.id, 'weekly');
    assert.equal(row.display.available, true);
    assert.equal(row.display.state, 'normal');
    assert.equal(row.windows.length, 3, 'the count stays in the list of its own page');
    assert.equal(quotaEvents(surface([row]), [row], now).allBlocked, false);
  }
});

test('an exhausted week still stops a subscription whose MCP count is left or used up', () => {
  for (const left of [40, 0]) {
    const [row] = rowsOf(member('zai', [win('session', 80, HOUR), win('weekly', 0, 3 * DAY), win('mcp', left, 9 * DAY)]));
    assert.equal(displayedWindow(row).wire.id, 'weekly');
    assert.equal(row.display.available, false);
    assert.equal(row.display.state, 'used_up');
    const events = quotaEvents(surface([row]), [row], now);
    assert.equal(events.allBlocked, true);
    assert.equal(events.ordered.find(event => event.kind === 'restore')?.at, now + 3 * DAY);
  }
});

test('a subscription with only an MCP count has no number of its own', () => {
  for (const left of [40, 0]) {
    const zai = member('zai', [win('mcp', left, 9 * DAY)]);
    // The notice as Go sends it with this verdict (quota_display.go).
    const heading = { en: 'Quota availability is unknown', zh: '暂不清楚哪些订阅可用' };
    for (const verdict of zai.accounts[0].quotaDisplay) verdict.availabilityNotice = { priority: 2, heading };
    const [row] = rowsOf(zai);
    assert.equal(displayedWindow(row), undefined);
    assert.deepEqual(quotaCells(row).fields, [undefined, undefined]);
    assert.equal(monthlyOnly(row), false);
    // Neither available nor used up: the count says nothing about the plan.
    assert.deepEqual([row.display.available, row.display.readingUsable, row.display.state], [false, false, 'normal']);
    // #3278: the count gives the tape no headline either, so the ordinary availability notice stands, alone or selected.
    assert.equal(row.display.headline, undefined);
    const events = quotaEvents(surface([row]), [row], now).ordered;
    const said = tapeConclusion(events, [row], undefined, now, 0);
    assert.equal(said.headline, undefined);
    assert.deepEqual(said.notice?.heading, heading);
    assert.equal(tapeConclusion(events, [row], row, now, 0).headline, undefined);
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
      return windowRow(deck(rows, locale), rows[0].windows[0], rows[0], now);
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
  const c = { ...deck(rows, locale), tapeOffset: ahead, tapeReadingAt: ahead ? now + ahead : null };
  return windowRow(c, rows[0].windows[1], rows[0], now);
}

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

test('a labelled value cell keeps the plain MCP name (#3028)', () => {
  const rows = rowsOf(member('zai', [win('mcp', 30, DAY, { mcpRemaining: 3 })]));
  for (const locale of ['en', 'zh-CN']) {
    const cell = value(deck(rows, locale), rows[0].windows[0], rows[0], now, true, false, '', true);
    assert.match(cell, /MCP/);
    assert.doesNotMatch(cell, /left|剩/, locale);
  }
});

test('the All view writes no MCP count, with one subscription or several, also without token readings (#3028)', () => {
  const tokens = left => [win('session', left, HOUR), win('weekly', left, 3 * DAY)];
  const count = win('mcp', 30, 9 * DAY, { mcpRemaining: 3 });
  const others = ['codex', 'claude', 'cursor', 'gemini'].map(id => member(id, tokens(60)));
  for (const [shape, windows] of [['with token readings', [...tokens(80), count]], ['token windows without a value', [...tokens(null), count]],
    ['the count alone', [count]]]) {
    const zcode = member('zai', windows);
    // One subscription, two, and more than the screen holds at once.
    for (const members of [[zcode], [zcode, others[0]], [zcode, ...others]]) {
      const rows = rowsOf(...members);
      for (const locale of ['en', 'zh-CN']) {
        const c = { ...deck(rows, locale), model: undefined, range: '7d' };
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

test('the Deck greys the month that the hover card says is old, beside a week read now (#4697)', () => {
  const golden = loadScenes();
  const { projection, surfaces } = golden.scenes.find(scene => scene.name === 'monthly_credits_old_week');
  const drawnAt = Date.parse(golden.now);
  const [row] = quotaRows({ projection, subscriptions: [] }, drawnAt);
  const month = row.windows.find(window => window.wire.usedCredits != null);
  const week = row.windows.find(window => window !== month);
  assert.ok(surfaces.widget.rows.find(tile => tile.card).card.oldMonthly);
  assert.deepEqual([month.stale, week.stale], [true, false]);
  for (const locale of ['en', 'zh-CN']) {
    const c = { ...deck([row], locale), model: undefined, range: '7d', readingOffset: 0 };
    assert.equal(projectWindow(c, month, row, drawnAt, false).muted, true);
    assert.equal(projectWindow(c, week, row, drawnAt, false).muted, false);
    assert.match(quotaRowsHTML(c, undefined, [row], drawnAt, true), /te-monthly-credits te-muted/);
  }
});
