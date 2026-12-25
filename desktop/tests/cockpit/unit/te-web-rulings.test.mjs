// SPDX-License-Identifier: MIT
// Design rulings 12-16 (accept-1216/design-rulings-zh.md) for the Full Panel web pages. The number in each test name is the question.
import { teGlanceConclusion } from '../../../cockpit/.tmp/compiled/src/strings/te/quota.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { withQuotaDisplay } from '../quota-display-fixture.mjs';

globalThis.document ??= { documentElement: {}, timeline: { currentTime: 0 } };
linkCompiledStudy();
const compiled = '../../../cockpit/.tmp/compiled/src/';
const { conclusions, quotaPace, value } = await import(compiled + 'skins/te/pages/quota.js');
const { quotaRows } = await import(compiled + 'skins/te/quota.js');
const { quotaRowsHTML } = await import(compiled + 'skins/te/pages/quota.js');
const { teCopy, teCountdown } = await import(compiled + 'strings/te/common.js');
const { teGapSpan, teWindowPeriod } = await import(compiled + 'strings/te/quota.js');
const { usageNumber } = await import(compiled + 'skins/te/usage-data.js');
const { shareText, usageSlots } = await import(compiled + 'skins/te/usage.js');
const { observe, readAt } = await import(compiled + 'skins/te/page.js');
const { act } = await import(compiled + 'skins/te/input.js');

const now = new Date(2026, 11, 15, 12).getTime();
const HOUR = 3_600_000;
const utc = at => new Date(at).toISOString().slice(11, 16);

function stub(locale, rows, extra = {}) {
  const c = {
    appearance: { locale }, rows, gap: null, tapeOffset: 0, tapeReadingAt: null, page: 0, glance: false, models: [], modelID: '', preview: null, holdingDial: false,
    scope: 'all', note: '', range: 'today', root: { dataset: {} }, model: { now, data: { projection: { rows: [] } } }, engineBusy: false, showUsed: false, active: true,
    local: text => text[locale === 'zh-CN' ? 'zh' : 'en'],
    text: key => teCopy[locale][key],
    since: minutes => teCountdown(locale, minutes),
    shortTime: at => utc(at),
    ...extra,
  };
  return c;
}
const wire = (id, role, durationSeconds, label) => ({ id, role, durationSeconds, label, poolKey: 'main', modelScope: null });
const win = (wireWindow, fields) => ({ wire: wireWindow, remaining: 50, reset: now + 3 * HOUR, runOut: null, full: false, pace: null, ...fields });
// The page draws Go's display object, so a stub row carries the one Go would send for it: usable while read and not waiting
// (kept for an hour once old), available when every plan window has room or may run over, billed per use at a full 0 %.
const display = ({ windows, failed, consent, stale, observed }) => {
  const plan = windows.filter(window => window.remaining !== null);
  const readingUsable = !failed && !consent && (!stale || (now - observed >= 0 && now - observed <= HOUR));
  return { state: 'normal', readingUsable, available: readingUsable && plan.length > 0 && plan.every(window => window.full || window.remaining > 0),
    payAsYouGo: plan.some(window => window.full && window.remaining <= 0), order: '', cells: [{}, {}], windows: [] };
};
const row = (id, name, windows, fields = {}) => {
  const stub = { id, row: { id, name: { en: name, zh: name } }, windows, failed: false, consent: false, stale: false, observed: now, account: { kind: 'subscription', valueState: 'current', plan: { id: '', name: null } }, ...fields };
  return { display: display(stub), ...stub };
};
const five = wire('5h', 'session', 18_000, { en: '5 hours', zh: '5 小时' });
const week = wire('wk', 'weekly', 604_800, { en: 'Week', zh: '周' });
const gapText = html => /<p class="te-tape-note te-muted">([^<]*)<\/p>/.exec(html)?.[1];
const exhausted = () => row('codex', 'Codex', [win(five, { remaining: 0, reset: now + 3 * HOUR })]);
const other = (id, name, windowFields, rowFields) => row(id, name, [win(week, { reset: now + 5 * 24 * HOUR, ...windowFields })], rowFields);
function gapPage(locale, rows, gapRow = rows[0], gapWindow = gapRow.windows[0]) {
  const c = stub(locale, rows, { gap: { row: gapRow.id, window: gapWindow.wire.id } });
  return conclusions(c, undefined, rows, now, false);
}

test('#1932: the All view keeps the run-out headline and the expired reading detail', () => {
  const capture = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/rows-quota-display-rebuilt.json', import.meta.url), 'utf8')).result.data;
  const [expired] = quotaRows({ ...capture, subscriptions: [] }, now);
  const current = row('claude', 'Claude Code', [win(five, { runOut: now + HOUR, pace: 'tight' })]);
  const rows = [expired, current];
  const markup = conclusions(stub('en', rows), undefined, rows, now, false);
  assert.match(markup, /^<h2[^>]*title="Claude Code 5-hour runs out ~13:00 \(at current pace\) · Kimi Code reading[^"]*"[^>]*>.*<small> \(at current pace\)<\/small><\/h2>/);
  assert.match(markup, /title="[^"]* · Kimi Code reading is out of date · Updates after the next successful read\."/);
  assert.doesNotMatch(markup, /te-tape-note/);
});

test('section 5: a subscription the engine says lasts to its reset (on_track, surplus, full) covers the gap', () => {
  for (const pace of ['on_track', 'surplus', 'full']) {
    const rows = [exhausted(), other('claude', 'Claude Code', { pace, full: pace === 'full' })];
    assert.equal(gapText(gapPage('en', rows)), 'Available through the gap: Claude Code (at current pace)', pace);
    assert.equal(gapText(gapPage('zh-CN', rows)), '那段时间还能用的：Claude Code（按当前速度）', pace);
  }
});

test('Q23: the covering list keeps subscription order and puts pay-as-you-go last, marked', () => {
  const metered = row('cursor', 'Cursor', [win(week, { remaining: 0, full: true, pace: 'full', reset: now + 5 * 24 * HOUR })]);
  const rows = [exhausted(), metered, other('claude', 'Claude Code', { pace: 'on_track' }), other('gemini', 'Gemini CLI', { pace: 'surplus' })];
  assert.equal(gapText(gapPage('en', rows)), 'Available through the gap: Claude Code, Gemini CLI, Cursor (PAYG) (at current pace)');
  assert.equal(gapText(gapPage('zh-CN', rows)), '那段时间还能用的：Claude Code、Gemini CLI、Cursor（按量）（按当前速度）');
});

test('Q23: a run-out after the gap ends also covers; one before it does not', () => {
  const covers = other('a', 'Alpha', { pace: 'tight', runOut: now + 4 * HOUR });
  const falls = other('b', 'Beta', { pace: 'tight', runOut: now + 2 * HOUR });
  assert.match(gapText(gapPage('en', [exhausted(), covers, falls])), /^Available through the gap: Alpha \(at current pace\)$/);
});

test('Q23: a run-out time before the gap ends wins over a pace of on_track', () => {
  const early = other('a', 'Alpha', { pace: 'on_track', runOut: now + 2 * HOUR });
  const late = other('b', 'Beta', { pace: 'on_track', runOut: now + 4 * HOUR });
  assert.equal(gapText(gapPage('en', [exhausted(), early, late])), 'Available through the gap: Beta (at current pace)');
  assert.equal(gapText(gapPage('en', [exhausted(), early])), 'No subscription lasts through the gap (at current pace)');
});

test('Q23: gap coverage uses the engine forecast when the reset is unknown', () => {
  const capture = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/rows-window-deadlines.json', import.meta.url), 'utf8')).result.data.projection;
  const kimi = structuredClone(capture.rows.find(item => item.id === 'kimi')), account = kimi.accounts[0];
  const weekly = { ...account.windows.find(item => item.role === 'weekly'), remainingPercent: 10,
    current: true, validUntil: '2099-01-01T00:00:00Z', observedAt: null /* the capture's own window time would stay behind the moved clock */ };
  for (const key of ['resetsAt', 'displayUntil', 'displayEnds', 'nextChangeAt']) delete weekly[key];
  Object.assign(kimi, { state: 'fresh', expiresAt: '2099-01-01T00:00:00Z' });
  Object.assign(account, { valueState: 'current', subscriptionRef: 'kimi-ref', freshUntil: '2099-01-01T00:00:00Z', observedAt: new Date(now).toISOString(), windows: [weekly] });
  delete account.lastFailure;
  const gapText20 = minutes => {
    const forecast = { source: 'kimi', subscriptionRef: 'kimi-ref', windowId: weekly.id, pace: 'tight', observedAt: account.observedAt,
      basis: minutes === null ? 'none' : 'recent-rate', runsOutAt: minutes === null ? null : new Date(now + minutes * 60_000).toISOString() };
    const [read] = quotaRows(withQuotaDisplay({ projection: { ...capture, rows: [kimi] }, subscriptions: [], details: { forecasts: [forecast] } }), now);
    assert.equal(read.windows[0].pace, 'tight');
    assert.equal(read.windows[0].forecastAt, minutes === null ? null : now + minutes * 60_000);
    assert.equal(read.windows[0].runOut, null, 'the Full Panel writes no warning without a reset');
    return gapText(gapPage('en', [row('codex', 'Codex', [win(five, { remaining: 0, reset: now + 20 * 60_000 })]), read]));
  };
  assert.match(gapText20(40), /^Available through the gap: Kimi/);
  assert.equal(gapText20(10), 'No subscription lasts through the gap (at current pace)');
  assert.equal(gapText20(null), 'Not enough readings to estimate yet');
});

test('#2005: a full window with no reset and no forecast is not evidence for the gap', () => {
  const capture = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/rows-window-deadlines.json', import.meta.url), 'utf8')).result.data.projection;
  const kimi = structuredClone(capture.rows.find(item => item.id === 'kimi')), account = kimi.accounts[0];
  const weekly = { ...account.windows.find(item => item.role === 'weekly'), remainingPercent: 0, full: true,
    current: true, observedAt: new Date(now).toISOString(), validUntil: '2099-01-01T00:00:00Z' };
  for (const key of ['resetsAt', 'displayUntil', 'displayEnds', 'nextChangeAt']) delete weekly[key];
  Object.assign(kimi, { state: 'fresh', expiresAt: '2099-01-01T00:00:00Z' });
  Object.assign(account, { valueState: 'current', freshUntil: '2099-01-01T00:00:00Z', observedAt: new Date(now).toISOString(), windows: [weekly] });
  delete account.lastFailure;
  const [read] = quotaRows(withQuotaDisplay({ projection: { ...capture, rows: [kimi] }, subscriptions: [], details: { forecasts: [] } }), now);
  assert.equal(read.windows[0].full, true);
  assert.ok(Number.isNaN(read.windows[0].reset));
  assert.equal(read.windows[0].forecastAt, null);
  assert.equal(gapText(gapPage('en', [exhausted(), read])), 'Not enough readings to estimate yet');
  // An explicit engine time past the gap's end is evidence, reset or not.
  read.windows[0].forecastAt = now + 4 * HOUR;
  assert.match(gapText(gapPage('en', [exhausted(), read])), /^Available through the gap: Kimi/);
});

test('Q23: nobody lasts, but every forecast is known: say so with the pace basis', () => {
  const rows = [exhausted(), other('a', 'Alpha', { pace: 'tight', runOut: now + HOUR })];
  assert.equal(gapText(gapPage('en', rows)), 'No subscription lasts through the gap (at current pace)');
  assert.equal(gapText(gapPage('zh-CN', rows)), '那段时间没有一直能用的订阅（按当前速度）');
});

test('Q23: nobody lasts and one forecast is missing: "not enough readings", never "none"', () => {
  const rows = [exhausted(), other('a', 'Alpha', { pace: 'tight', runOut: now + HOUR }), other('b', 'Beta', { pace: null })];
  assert.equal(gapText(gapPage('en', rows)), 'Not enough readings to estimate yet');
  assert.equal(gapText(gapPage('zh-CN', rows)), '读数还不够，估不出来');
  const unreadable = [exhausted(), other('c', 'Gamma', { pace: 'on_track' }, { failed: true })];
  assert.equal(gapText(gapPage('en', unreadable)), 'Not enough readings to estimate yet');
});

test('Q23: one unreadable plan window leaves the subscription unknown, whatever its other window says', () => {
  const half = readable => row('claude', 'Claude Code', [win(five, { remaining: null }), win(week, { reset: now + 5 * 24 * HOUR, ...readable })]);
  assert.equal(gapText(gapPage('en', [exhausted(), half({ pace: 'on_track' })])), 'Not enough readings to estimate yet');
  // The other window is known to end first: that subscription cannot cover, read or not.
  assert.equal(gapText(gapPage('en', [exhausted(), half({ pace: 'tight', runOut: now + HOUR })])), 'No subscription lasts through the gap (at current pace)');
  // Another subscription that does cover is still named.
  assert.equal(gapText(gapPage('en', [exhausted(), half({ pace: 'on_track' }), other('gemini', 'Gemini CLI', { pace: 'surplus' })])), 'Available through the gap: Gemini CLI (at current pace)');
});

test('#2005: a window that resets before the gap ends cannot promise the whole gap on its own', () => {
  const gapRow = () => row('zcode', 'ZCode', [win(week, { remaining: 40, runOut: now + 12 * HOUR, reset: now + 84 * HOUR, pace: 'tight' })]);
  const short = (fields, ...more) => row('claude', 'Claude Code', [win(five, { reset: now + 3 * HOUR, ...fields }), ...more]);
  const text = candidate => gapText(gapPage('en', [gapRow(), candidate]));
  const unknown = 'Not enough readings to estimate yet';
  for (const pace of ['on_track', 'surplus', 'full']) assert.equal(text(short({ pace, full: pace === 'full' })), unknown, pace);
  // Resetting inside the gap is no better than resetting before it; resetting as the gap ends covers it.
  assert.equal(text(short({ pace: 'on_track', reset: now + 48 * HOUR })), unknown);
  assert.equal(text(short({ pace: 'on_track', reset: now + 84 * HOUR })), 'Available through the gap: Claude Code (at current pace)');
  // Another plan window of the same subscription that reaches the gap's end is the evidence for it.
  assert.equal(text(short({ pace: 'on_track' }, win(week, { reset: now + 5 * 24 * HOUR, pace: 'on_track' }))), 'Available through the gap: Claude Code (at current pace)');
  // That longer window still has to be read, and its run-out still wins.
  assert.equal(text(short({ pace: 'on_track' }, win(week, { reset: now + 5 * 24 * HOUR }))), unknown);
  assert.equal(text(short({ pace: 'on_track' }, win(week, { reset: now + 5 * 24 * HOUR, pace: 'tight', runOut: now + 24 * HOUR }))),
    'No subscription lasts through the gap (at current pace)');
});

test('#2017: a window that resets before the gap starts cannot rule a subscription out', () => {
  // The gap runs from 12 hours to 84 hours from now.
  const gapRow = () => row('zcode', 'ZCode', [win(week, { remaining: 40, runOut: now + 12 * HOUR, reset: now + 84 * HOUR, pace: 'tight' })]);
  const short = (fields, ...more) => row('claude', 'Claude Code', [win(five, { reset: now + 3 * HOUR, ...fields }), ...more]);
  const text = candidate => gapText(gapPage('en', [gapRow(), candidate]));
  const weekly = () => win(week, { reset: now + 5 * 24 * HOUR, pace: 'on_track' });
  const covered = 'Available through the gap: Claude Code (at current pace)';
  const unknown = 'Not enough readings to estimate yet';
  const nobody = 'No subscription lasts through the gap (at current pace)';
  const usedUp = { remaining: 0, pace: 'exhausted' }, runsOut = { pace: 'tight', runOut: now + HOUR };
  for (const fields of [usedUp, runsOut]) {
    assert.equal(text(short(fields, weekly())), covered);
    assert.equal(text(short(fields)), unknown);
    // Resetting as the gap starts is still before it; resetting inside it rules the subscription out.
    assert.equal(text(short({ ...fields, reset: now + 12 * HOUR }, weekly())), covered);
    assert.equal(text(short({ ...fields, reset: now + 13 * HOUR }, weekly())), nobody);
  }
});

test('Q23: the used-up first line keeps the fact and the gap length; no recommendation words', () => {
  const html = gapPage('zh-CN', [exhausted(), other('claude', 'Claude Code', { pace: 'on_track' })]);
  assert.match(html, /Codex 5 小时额度已用完 · 15:00 恢复/);
  assert.match(html, /<small>空档 3时<\/small>/);
  assert.doesNotMatch(html, /先用|first|then /);
});

test('Q23: a projected gap writes its length: hours under 36, days from 36 hours, the window as a word in English', () => {
  assert.equal(teGapSpan('en', 35 * HOUR), '35 hours');
  assert.equal(teGapSpan('en', 36 * HOUR), '2 days');
  assert.equal(teGapSpan('zh-CN', 72 * HOUR), '3 天');
  assert.equal(teGapSpan('zh-CN', 5 * HOUR), '5 小时');
  const zcode = row('zcode', 'ZCode', [win(week, { remaining: 40, runOut: now + 12 * HOUR, reset: now + 12 * HOUR + 72 * HOUR, pace: 'tight' })]);
  const rows = [zcode, other('claude', 'Claude Code', { pace: 'on_track' })];
  assert.equal(/<h2[^>]*><span[^>]*>([^<]*)<\/span>/.exec(gapPage('zh-CN', rows))[1], 'ZCode 周额预计空档约 3 天（按当前速度）');
  assert.equal(/<h2[^>]*><span[^>]*>([^<]*)<\/span>/.exec(gapPage('en', rows))[1], 'ZCode weekly: projected gap about 3 days (at current pace)');
  assert.equal(gapText(gapPage('en', rows)), 'Available through the gap: Claude Code (at current pace)');
});

test('Q12: time still to wait never reads earlier than the truth', () => {
  assert.equal(teCountdown('zh-CN', 59 + 10 / 60), '1时');
  assert.equal(teCountdown('en', 59 + 10 / 60), '1h');
  assert.equal(teCountdown('zh-CN', 140 * 60 + 1), '5天21时');
  assert.equal(teCountdown('en', 140 * 60 + 1), '5d 21h');
  assert.equal(teCountdown('zh-CN', 2 * 1440 + 5 * 60 + 1), '2天6时');
  assert.equal(teCountdown('zh-CN', 3 * 1440 - 1), '3天');
  assert.equal(teCountdown('en', 3 * 1440 - 1), '3d');
  assert.equal(teCountdown('zh-CN', 45), '45 分钟');
  assert.equal(teCountdown('zh-CN', 3 * 60 + 12), '3时12分');
  assert.equal(teCountdown('en', 2 * 1440 + 5 * 60), '2d 5h');
});

test('Q16: token units round at 1000 into the next unit and never write 1000K', () => {
  assert.deepEqual(usageNumber(999), ['999', '']);
  assert.deepEqual(usageNumber(0), ['0', '']);
  assert.deepEqual(usageNumber(1_000), ['1', 'K']);
  assert.deepEqual(usageNumber(999_949), ['999.9', 'K']);
  assert.deepEqual(usageNumber(999_950), ['1', 'M']);
  assert.deepEqual(usageNumber(12_000_000), ['12', 'M']);
  assert.deepEqual(usageNumber(16_540_000), ['16.5', 'M']);
  assert.deepEqual(usageNumber(999_950_000), ['1', 'B']);
});

test('Q16: a share above zero and under half a percent reads <1%', () => {
  assert.equal(shareText(0.2), '&lt;1%');
  assert.equal(shareText(0.5), '1%');
  assert.equal(shareText(64.4), '64%');
  assert.equal(shareText(100), '100%');
});

test('Q11: the 30 day bars are five weeks counted back from today, each labelled with its own dates', () => {
  const today = new Date(2026, 10, 4, 12);
  for (const locale of ['zh-CN', 'en']) for (const retained of [false, true]) {
    const slots = usageSlots(today, '30d', locale, retained);
    assert.deepEqual(slots.map(slot => slot.label), ['10/6–7', '10/8–14', '10/15–21', '10/22–28', '10/29–11/4']);
    assert.equal(slots.at(-1).current, !retained);
    assert.equal(slots[0].endsAt - slots[0].startsAt, 2 * 86_400_000 - (new Date(2026, 9, 6).getTimezoneOffset() - new Date(2026, 9, 8).getTimezoneOffset()) * 60_000);
  }
});

test('Q15: used share minus elapsed share, written only when more than 5 points apart', () => {
  const fiveHour = remaining => win(five, { remaining, reset: now + 0.2 * 18_000_000 });
  const r = row('a', 'A', []);
  const words = { 'zh-CN': ['用得比时间快', '用得比时间慢'], en: ['Above even pace', 'Below even pace'] };
  for (const locale of ['zh-CN', 'en']) {
    const c = stub(locale, [r]);
    assert.equal(quotaPace(c, fiveHour(10), r, now), words[locale][0], 'used 90, elapsed 80');
    assert.equal(quotaPace(c, fiveHour(25), r, now), '', 'used 75, elapsed 80: within 5');
    assert.equal(quotaPace(c, fiveHour(15), r, now), '', 'used 85, elapsed 80: exactly 5');
    assert.equal(quotaPace(c, fiveHour(14), r, now), words[locale][0], 'used 86, elapsed 80');
    assert.equal(quotaPace(c, fiveHour(26), r, now), words[locale][1], 'used 74, elapsed 80');
    assert.equal(quotaPace(c, win(week, { remaining: 79, reset: now + 0.006 * 604_800_000 }), r, now), words[locale][1], 'weekly used 21, elapsed 99.4');
  }
});

test('Q15: no sentence for old readings, overage, unknown reset; the used-up window waits; a trusted run-out names its time', () => {
  const fresh = row('a', 'A', []);
  const c = stub('en', [fresh]);
  const base = { remaining: 10, reset: now + 0.2 * 18_000_000 };
  assert.equal(quotaPace(c, win(five, base), row('a', 'A', [], { stale: true }), now), '');
  assert.equal(quotaPace(c, win(five, { ...base, remaining: 0, full: true }), fresh, now), '');
  assert.equal(quotaPace(c, win(five, { ...base, reset: NaN }), fresh, now), '');
  assert.equal(quotaPace(c, win(five, { ...base, remaining: 0 }), fresh, now), 'Wait for the reset');
  assert.equal(quotaPace(c, win(five, { ...base, runOut: now + HOUR / 2, pace: 'tight' }), fresh, now), 'Runs out ~12:30 (at current pace)');
  assert.equal(quotaPace(stub('zh-CN', [fresh]), win(five, { ...base, runOut: now + HOUR / 2 }), fresh, now), '约 12:30 用完（按当前速度）');
});

test('Q3: a trusted early run-out puts a small "!" block next to that window\'s number; the row itself carries no warning state', () => {
  const c = stub('en', []);
  const r = row('a', 'A', []);
  const flagged = value(c, win(five, { remaining: 10, runOut: now + HOUR, pace: 'tight' }), r, now, false, true);
  assert.match(flagged, /<b[^>]*><span data-role="reading-number">10<sup>%<\/sup><\/span><\/b>[\s\S]*<i class="te-badge te-warning">!<\/i>/);
  const plain = value(c, win(five, { remaining: 10 }), r, now, false, true);
  assert.doesNotMatch(plain, /te-warning/);
});

test('Q2: when the number on screen was read: today a time, yesterday the word, earlier the month and day', () => {
  const c = stub('en', []);
  const at = new Date(2026, 11, 15, 12, 0).getTime();
  const read = (day, hour, minute) => readAt(c, new Date(2026, 11, day, hour, minute).getTime(), at);
  assert.equal(read(15, 10, 7), utc(new Date(2026, 11, 15, 10, 7).getTime()));
  assert.equal(read(14, 23, 59), 'yesterday');
  assert.equal(read(14, 0, 1), 'yesterday');
  assert.equal(read(13, 18, 0), '12/13');
  assert.equal(readAt(c, new Date(2026, 10, 2, 9, 0).getTime(), at), '11/2');
});

test('Q2: a row that failed to read says "Can\'t read · time"; never read says only "Can\'t read"', () => {
  for (const [locale, word] of [['en', "Can't read"], ['zh-CN', '读不到']]) {
    const c = stub(locale, []);
    const failed = row('a', 'A', [], { failed: true, observed: new Date(2026, 11, 15, 10, 7).getTime() });
    assert.equal(observe(c, failed, new Date(2026, 11, 15, 12).getTime()), word + ' · ' + utc(failed.observed));
    assert.equal(observe(c, { ...failed, observed: new Date(2026, 11, 14, 22).getTime() }, new Date(2026, 11, 15, 1).getTime()), word + ' · ' + teCopy[locale].yesterday);
    assert.equal(observe(c, { ...failed, observed: NaN }, now), word);
  }
});

test('Q18: the page key keeps a time being previewed and returns to All', () => {
  const rows = Array.from({ length: 6 }, (_, index) => row('r' + index, 'R' + index, []));
  const actions = [];
  const glass = { querySelector: () => null, children: [] };
  const c = stub('en', rows, {
    tapeOffset: 3 * HOUR, tapeHover: 0.3, page: 0, scope: 'r2', screenPage: 0, hardware: undefined, alerts: false, more: false, detected: [],
    actions: { action: (...args) => actions.push(args) }, get: () => ({ disabled: false }), refresh() {}, widgetTapeMinute: 777,
    root: { dispatchEvent() {}, hasAttribute: () => false, dataset: { reduceMotion: 'true' } },
    abort: new AbortController(),
    screen: { dataset: {}, getBoundingClientRect: () => ({ height: 528 }), animate: () => ({ addEventListener() {}, cancel() {} }) },
    top: { ...glass, cloneNode: () => ({ ...glass }) }, lower: { ...glass, cloneNode: () => ({ ...glass }) },
    pages: { models: { wireframe: false, onLeave() {}, onReselect() {} } },
    reminderMemory: { acknowledge() {} },
  });
  act(c, 'next');
  assert.equal(c.tapeOffset, 3 * HOUR, 'the previewed moment does not change');
  assert.equal(c.widgetTapeMinute, 777);
  assert.equal(c.scope, 'all');
  assert.equal(c.page, 1);
  assert.deepEqual(actions.filter(item => item[0] === 'deckTape'), []);
  act(c, 'next');
  assert.equal(c.page, 0, 'the last page cycles back to the first');
  assert.equal(c.tapeOffset, 3 * HOUR);
});

test('five-hour labels carry their own cadence; named limits still show the period', () => {
  for (const [locale, label, period] of [['en', '5 hours', 'Every 5 hours'], ['zh-CN', '5 小时', '每 5 小时']]) {
    assert.equal(teWindowPeriod(locale, 18_000, label), '');
    assert.equal(teWindowPeriod(locale, 18_000, 'Opus'), period);
  }
});

test('#2233: the quota conclusion orders a factual return within quota and a forecast run-out', () => {
  const metered = row('cursor', 'Cursor', [win(five, { remaining: 0, full: true, reset: now + HOUR })], { account: { kind: 'subscription', valueState: 'current', plan: {} } });
  const forecast = row('claude', 'Claude', [win(five, { runOut: now + 2 * HOUR })]);
  const rows = [forecast, metered];
  const all = conclusions(stub('en', rows), undefined, rows, now, false);
  assert.match(all, /title="Cursor back within quota 13:00 \(pay-as-you-go now\)"/);
  forecast.windows[0].runOut = now + HOUR / 2;
  assert.match(conclusions(stub('en', rows), undefined, rows, now, false), /Claude 5-hour runs out ~12:30/);
  const selected = conclusions(stub('zh-CN', rows, { scope: 'cursor' }), metered, rows, now, false);
  assert.match(selected, /13:00 回到额度内（现在按量）/);
});

test('#2233: a retained overage window on a fresh row does not replace a current forecast', () => {
  const metered = row('cursor', 'Cursor', [
    win(five, { stale: true, remaining: 0, full: true, reset: now + HOUR }),
    win(week, { stale: false }),
  ], { account: { kind: 'subscription', valueState: 'current', plan: {} } });
  const forecast = row('claude', 'Claude', [win(five, { runOut: now + 2 * HOUR })]);
  const rows = [metered, forecast];
  const all = conclusions(stub('en', rows), undefined, rows, now, false);
  assert.match(all, /Claude 5-hour runs out ~14:00/);
  assert.doesNotMatch(all, /back within quota/);
  const selected = conclusions(stub('en', rows, { scope: 'cursor' }), metered, rows, now, false);
  assert.doesNotMatch(selected, /back within quota/i);
});

test('#2233: the next return within quota stays visible alongside an expired-reading notice', () => {
  const capture = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/rows-quota-display-rebuilt.json', import.meta.url), 'utf8')).result.data;
  const [expired] = quotaRows({ ...capture, subscriptions: [] }, now);
  const metered = row('cursor', 'Cursor', [win(five, { remaining: 0, full: true, reset: now + HOUR })]);
  const forecast = row('claude', 'Claude Code', [win(five, { runOut: now + 2 * HOUR, pace: 'tight' })]);
  const rows = [expired, metered, forecast];
  const markup = conclusions(stub('en', rows), undefined, rows, now, false);
  assert.match(markup, /title="Cursor back within quota 13:00 \(pay-as-you-go now\) · /);
  assert.match(markup, /title="[^"]* · Kimi Code reading is out of date · Updates after the next successful read\."/);
  assert.doesNotMatch(markup, /te-tape-note/);
});

test('#2013: returning within quota requires every exhausted plan window to reset', () => {
  const metered = row('cursor', 'Cursor', [
    win(five, { remaining: 0, full: true, reset: now + HOUR }),
    win(week, { remaining: 0, full: true, reset: now + 3 * HOUR }),
  ]);
  const forecast = row('claude', 'Claude', [win(five, { runOut: now + 2 * HOUR })]);
  const rows = [metered, forecast];
  const render = () => conclusions(stub('en', rows), undefined, rows, now, false);
  assert.match(render(), /Claude 5-hour runs out ~14:00/);
  forecast.windows[0].runOut = now + 4 * HOUR;
  assert.match(render(), /Cursor back within quota 15:00/);
  for (const reset of [NaN, now]) {
    metered.windows[1].reset = reset;
    assert.doesNotMatch(render(), /back within quota/);
  }
  metered.windows[1].reset = now + 3 * HOUR;
  metered.windows[1].stale = true;
  assert.doesNotMatch(render(), /back within quota/);
});

test('#3050: the English line of one selected subscription opens with a capital', () => {
  const claude = row('claude', 'Claude', [win(week, { reset: now + HOUR })]);
  const line = (locale, scope) => conclusions(stub(locale, [claude], scope ? { scope } : {}), scope ? claude : undefined, [claude], now, false);
  assert.match(line('en', 'claude'), /title="Weekly resets 13:00"/);
  assert.match(line('en', 'claude'), />Weekly resets 13:00<\/span>/);
  assert.match(line('en', 'claude'), /data-compact="Resets 13:00"/);
  // Behind the subscription's name the sentence goes on as before, and Chinese is not touched.
  assert.match(line('en'), /title="Claude weekly resets 13:00"/);
  assert.match(line('en'), />weekly resets 13:00<\/span>/);
  assert.match(line('zh-CN', 'claude'), /title="周额 13:00 重置"/);
});

test('spec section 5: without a time every event kind reads as the preview text after the plate', () => {
  const texts = locale => {
    const words = teGlanceConclusion[locale], window = locale === 'en' ? 'weekly' : '周';
    return [words.restore(''), words.overage(''), words.forecast(window, ''), words.forecast('', ''),
      words.reset(window, ''), words.reset('', ''), words.announced(''), words.confirmed('')];
  };
  assert.deepEqual(texts('en'), ['back', 'back within quota (pay-as-you-go now)', 'weekly runs out (at current pace)',
    'runs out (at current pace)', 'weekly resets', 'resets', 'announced reset (unconfirmed)', 'extra reset (confirmed)']);
  assert.deepEqual(texts('zh-CN'), ['恢复', '回到额度内（现在按量）', '周额用完（按当前速度）', '用完（按当前速度）',
    '周额重置', '重置', '官宣重置（待确认）', '额外重置（已确认）']);
  // #2501: the short overage line states the same two facts as the full one.
  assert.equal(teGlanceConclusion.en.overageShort('13:00'), 'back within quota 13:00 (PAYG now)');
  assert.equal(teGlanceConclusion['zh-CN'].overageShort('13:00'), '13:00 回到额度内（现在按量）');
  // The live line keeps its time.
  assert.equal(teGlanceConclusion.en.reset('weekly', '13:00'), 'weekly resets 13:00');
  assert.equal(teGlanceConclusion['zh-CN'].reset('周', '13:00'), '周额 13:00 重置');
  assert.equal(teGlanceConclusion['zh-CN'].reset('', '13:00'), '13:00 重置');
});

// #2708: the engine's expiry notice, as Go sends it for a subscription whose reading was withdrawn for its age.
const expiryNotice = { priority: 3, showWithAvailable: true, heading: { en: 'Readings are out of date', zh: '读数已过期' },
  detail: { en: 'Updates after the next successful read.', zh: '下次成功读取后更新' } };
const expiredRow = (id, name) => row(id, name, [], { stale: true, account: { kind: 'subscription', valueState: 'none', plan: { id: '', name: null } },
  display: { state: 'stale', readingUsable: false, available: false, payAsYouGo: false, order: '', cells: [{}, {}], windows: [], availabilityNotice: expiryNotice } });
const headingOf = markup => /<h2[^>]*>(.*?)<\/h2>/s.exec(markup)[1].replace(/<small class="te-conclusion-more">.*<\/small>/s, '').replace(/<[^>]*>/g, '');
const deck = (locale, rows, selected, extra = {}) =>
  conclusions(stub(locale, rows, { scope: selected?.id ?? 'all', ...extra }), selected, rows, now, false);

test('#2708: the page of one expired subscription names it as out of date', () => {
  for (const [locale, text] of [['en', 'Codex reading is out of date'], ['zh-CN', 'Codex 读数过期']]) {
    const old = expiredRow('codex', 'Codex');
    for (const rows of [[old], [old, other('claude', 'Claude Code')]]) assert.equal(headingOf(deck(locale, rows, old)), text);
  }
});

test('#2708: the Glance names the out-of-date subscriptions, also when every reading is old', () => {
  for (const [locale, one, two, general] of [
    ['en', 'Codex reading is out of date', 'Codex, Claude Code readings are out of date', 'Readings are out of date'],
    ['zh-CN', 'Codex 读数过期', 'Codex、Claude Code 读数过期', '读数已过期']]) {
    const codex = expiredRow('codex', 'Codex'), claude = expiredRow('claude', 'Claude Code');
    const glance = rows => deck(locale, rows, undefined, { glance: true });
    assert.equal(headingOf(glance([codex])), one);
    const both = glance([codex, claude]);
    assert.equal(headingOf(both), two);
    // A line too long for the Glance falls back to the engine's heading.
    assert.ok(both.includes(`data-compact="${general}" title="${two}"`));
    // Beside a usable reading a routine reset does not take the notice's place.
    assert.equal(headingOf(glance([codex, other('cursor', 'Cursor')])), one);
  }
});

test('#2708 D791: the All page puts a known return first and names the old subscriptions beside a usable reading', () => {
  const codex = expiredRow('codex', 'Codex'), claude = expiredRow('claude', 'Claude Code');
  const current = other('cursor', 'Cursor');
  for (const [locale, named, general] of [['en', 'Codex reading is out of date', 'Readings are out of date'], ['zh-CN', 'Codex 读数过期', '读数已过期']]) {
    assert.equal(headingOf(deck(locale, [codex, current])), named);
    assert.equal(headingOf(deck(locale, [codex, claude])), general);
  }
  // A routine reset comes before the return in time; the return still leads, with the notice behind it.
  const used = other('cursor', 'Cursor', { remaining: 0, reset: now + 30 * HOUR });
  const routine = other('kimi', 'Kimi', { reset: now + 2 * HOUR });
  const rows = [codex, used, routine];
  for (const extra of [{}, { glance: true }]) assert.match(headingOf(deck('en', rows, undefined, extra)), /Cursor ?back /);
  assert.match(deck('en', rows), /title="Cursor back [^"]* · Codex reading is out of date · Updates after the next successful read\."/);
  // A return beyond the seven days of the engine's sentence does not.
  used.windows[0].reset = now + 8 * 24 * HOUR;
  assert.equal(headingOf(deck('en', rows)), 'Codex reading is out of date');
});

// Design review of #2785: a return or a run-out may lead the line, so the old row says itself that it is old.
test('#2708: an expired row says when it was last read, in place of its plan, on the Deck and the Glance', () => {
  const read = now - 3 * HOUR;
  const plan = name => ({ id: name, name: { en: name, zh: name } });
  const old = observed => ({ ...expiredRow('codex', 'Codex'), observed,
    account: { kind: 'subscription', valueState: 'none', plan: plan('Pro') } });
  const back = other('cursor', 'Cursor', { remaining: 0, reset: now + 30 * HOUR });
  const runsOut = other('kimi', 'Kimi', { runOut: now + 2 * HOUR });
  const filler = ['zai', 'grok', 'kiro'].map(id => other(id, id));
  for (const [locale, at, never] of [['en', `Last read ${utc(read)}`, 'Out of date'], ['zh-CN', `上次 ${utc(read)}`, '读数过期']]) {
    for (const lead of [back, runsOut]) {
      for (const [observed, words] of [[read, at], [NaN, never]]) {
        for (const rows of [[old(observed), lead], [old(observed), lead, ...filler]]) {
          for (const glance of [false, true]) {
            const markup = quotaRowsHTML(stub(locale, rows, { glance, model: undefined }), undefined, rows, now, false);
            const dense = glance && rows.length > 4;
            // From five rows the Glance has no second line: the same words in a tag behind the name, and for a screen reader.
            const shown = dense ? `class="te-glance-read te-glance-expired"[^>]*>${words}</small><span class="te-glance-spoken">${words}<` : `>${words}</small>`;
            assert.match(markup, new RegExp(shown), `${locale} ${glance ? 'Glance' : 'Deck'} ${rows.length}`);
            assert.doesNotMatch(markup, />Pro</);
          }
        }
      }
    }
  }
});

test('#2708: two subscriptions of one tool are told apart by their plan', () => {
  const claude = (id, plan, expired) => ({ ...(expired ? expiredRow(id, 'Claude Code') : other(id, 'Claude Code')),
    row: { id: 'claude', name: { en: 'Claude Code', zh: 'Claude Code' } },
    account: { kind: 'subscription', valueState: expired ? 'none' : 'current', plan: { id: plan, name: { en: plan, zh: plan } } } });
  for (const [locale, one, both] of [
    ['en', 'Claude Code Max reading is out of date', 'Claude Code Max, Claude Code Pro readings are out of date'],
    ['zh-CN', 'Claude Code Max 读数过期', 'Claude Code Max、Claude Code Pro 读数过期']]) {
    for (const glance of [false, true]) {
      const current = [claude('max', 'Max', true), claude('pro', 'Pro', false)];
      assert.equal(headingOf(deck(locale, current, undefined, { glance })), one);
      const old = [claude('max', 'Max', true), claude('pro', 'Pro', true)];
      // Beside no usable reading the All view keeps the engine's unnamed heading; the Glance names both.
      if (glance) assert.equal(headingOf(deck(locale, old, undefined, { glance })), both);
      else assert.equal(headingOf(deck(locale, old, old[1])), one.replace('Max', 'Pro'));
      if (!glance) assert.equal(headingOf(deck(locale, [...old, other('cursor', 'Cursor')])), both);
    }
  }
});

// D507 step 3 / Pulse b22fcc3: a window that may run over is "full" at 100% spent, not used up.
for (const [lang, overage, usedUp] of [['en', 'Overage', 'Used up'], ['zh-CN', '超额按量', '用完']])
  test(`D507 full pace is not used up (${lang})`, () => {
    const spentWord = teCopy[lang].used;
    const draw = full => {
      const rows = [other('codex', 'Codex', { remaining: 0, full })];
      return value(stub(lang, rows), rows[0].windows[0], rows[0], now, false, false);
    };
    const over = draw(true), spent = draw(false);
    assert.ok(over.includes(overage), 'the full window says it runs over: ' + over);
    assert.match(over, />0</, 'and reads 0');
    assert.ok(!over.includes(`>${spentWord}<`) && !over.includes(usedUp), 'never written as used up: ' + over);
    assert.ok(spent.includes(`>${spentWord}<`), 'control: a spent window is written as used up: ' + spent);
    assert.ok(!spent.includes(overage), spent);
  });
