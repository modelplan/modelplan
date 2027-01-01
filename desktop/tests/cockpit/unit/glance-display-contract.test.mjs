// SPDX-License-Identifier: MIT
// #3284: the web Glance is gone. The Deck keeps its own list of tape events (#2067).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { edgeClock, teEdgeFixture } from '../te-edge-fixture.mjs';

linkCompiledStudy();
const src = '../../../cockpit/.tmp/compiled/src/';
const { effectiveReset, isTapeEstimate, noticesFor, quotaEvents, tapeConclusion, tapeInputs, tapeNeighbours } = await import(src + 'display/events.js');
const { quotaDeadline, quotaRows } = await import(src + 'skins/te/quota.js');
const { tapeEventTime, tapeHTML } = await import(src + 'skins/te/tape.js');
const { conclusions } = await import('../quota-page-fixture.mjs');
const golden = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/surfaces/scenes.json', import.meta.url)));
const sceneAt = Date.parse(golden.now);
const readScene = name => quotaRows({
  projection: golden.scenes.find(scene => scene.name === name).projection, subscriptions: [],
}, sceneAt);
const table = JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json', import.meta.url)));
const now = Date.parse(table.now);
const minute = m => new Date(now + m * 60_000).toISOString();

function member(state, instant = now) {
  const { row, account, display } = table.cases.find(entry => entry.name === state + ' over ' + state);
  const tool = { ...row, name: { en: state, zh: state }, surfaces: ['dock'], accounts: [{ ...account, quotaDisplay: display }] };
  return quotaRows({ projection: { rows: [tool] }, subscriptions: [] }, instant)[0];
}

test('a confirmed reset after wake uses the account restart, the feed time or no clock', () => {
  const row = member('normal');
  row.account.subscriptionRef = 'account-one';
  row.unstable = false;
  const wake = new Date(now);
  wake.setHours(11, 46, 0, 0);
  const time = minutes => new Date(+wake - minutes * 60_000).toISOString();
  const event = { id: 'reset', rowId: row.row.id, status: 'confirmed', kind: 'direct_reset', source: {},
    publishedAt: time(200), confirmedAt: time(156), confirmedAtBasis: 'published', expiresAt: time(-60) };
  const render = changes => conclusions({
    appearance: { locale: 'en' }, rows: [row], models: [], scope: row.id, tapeOffset: 0, range: '7d',
    page: 0, root: { dataset: {} }, model: { now: +wake, data: { details: { resetEvents: [{ ...event, ...changes }] } } },
    local: text => text.en,
  }, row, [row], +wake, false);
  const arrival = { subscriptionRef: row.account.subscriptionRef, state: 'arrived', arrivedAt: time(158) };
  assert.match(render({}), /Extra reset 09:10 \(confirmed\)/);
  assert.match(render({ arrivals: [arrival] }), /Extra reset 09:08 \(confirmed\)/);
  assert.match(render({ arrivals: [{ ...arrival, subscriptionRef: 'other' }] }), /Extra reset 09:10 \(confirmed\)/);
  assert.match(render({ confirmedAt: undefined }), /Extra reset \(confirmed\)/);
  assert.match(render({ confirmedAt: time(0), confirmedAtBasis: 'firstSeen' }), /Extra reset \(confirmed\)/);
});

test('the Deck uses the count-only notice in the overview and for the chosen subscription', () => {
  const at = sceneAt;
  const [count] = readScene('count-only');
  const notice = count.display.availabilityNotice;
  assert.equal(notice.heading.en, 'Quota availability is unknown');
  assert.equal(tapeConclusion([], [count], count, at, 0).notice, notice);
  assert.equal(tapeConclusion([], [count], undefined, at, 0).notice, notice);
  const render = selected => conclusions({
    appearance: { locale: 'zh-CN' }, rows: [count], models: [], scope: selected?.id ?? 'all',
    tapeOffset: 0, range: '7d', page: 0, root: { dataset: {} }, model: { now: at }, local: text => text.zh,
  }, selected, [count], at, false);
  assert.match(render(count), /暂不清楚额度是否可用/);
  assert.match(render(undefined), /暂不清楚哪些订阅可用/);
  const mixed = readScene('count-only-beside-used-up');
  const spent = mixed.find(row => row.display.state === 'used_up');
  assert.equal(tapeConclusion([], mixed, spent, at, 0).notice, undefined);
  assert.equal(tapeConclusion([], mixed, undefined, at, 0).notice, mixed.find(row => row !== spent).display.availabilityNotice);
  const old = readScene('count-only-old');
  assert.equal(tapeConclusion([], old, undefined, at, 0).notice.heading.en, 'Readings are out of date');
  const available = old.find(row => row.display.available);
  assert.equal(tapeConclusion([], [available, count], undefined, at, 0).notice, undefined);
});

test('a selected usable reading still shows its expired plan notice', () => {
  const [old] = readScene('count-only-old').filter(row => row.display.availabilityNotice?.showWithAvailable);
  const notice = old.display.availabilityNotice;
  const usable = member('normal');
  const selected = { ...usable, display: { ...usable.display, availabilityNotice: notice } };
  assert.equal(selected.display.readingUsable, true);
  const conclusion = tapeConclusion([], [selected], selected, sceneAt, 0);
  assert.equal(conclusion.notice, notice);
  assert.equal(conclusion.named, true);
});

test('a selected API account without a wallet has no availability notice', () => {
  const rows = readScene('spent_today');
  const selected = rows.find(row => row.account?.kind === 'api' && !row.display.balance);
  assert.equal(selected.display.availabilityNotice.heading.en, 'Quota availability is unknown');
  assert.deepEqual(selected.windows, []);
  assert.equal(tapeConclusion([], rows, selected, sceneAt, 0).notice, undefined);
});

test('#4142 a day at the left edge stays on the strip while later quota changes lead the conclusion', () => {
  const row = member('runs_out');
  const today = { row, kind: 'announced', dateOnly: true, at: now };
  const later = now + 6 * 3_600_000;
  const conclusion = events => tapeConclusion(events, [row], undefined, now, 0);
  assert.equal(conclusion([today]).event, today);
  assert.equal(conclusion([today]).next, undefined);
  for (const kind of ['forecast', 'restore', 'overage']) {
    const change = { row, kind, at: later };
    const events = [today, change];
    assert.equal(conclusion(events).event, change);
    assert.equal(conclusion(events).next, change);
    assert.equal(tapeNeighbours(events, now, later - now).previous, today);
  }
  const routine = { row, kind: 'reset', at: now + 3_600_000 };
  const forecast = { row, kind: 'forecast', at: later };
  assert.equal(conclusion([today, routine]).event, today);
  assert.equal(conclusion([today, routine, forecast]).event, forecast);
  assert.equal(conclusion([today, routine, forecast]).next, routine);
  row.display = { ...row.display, headline: undefined, available: false, availabilityNotice: { priority: 1 } };
  assert.equal(conclusion([today, forecast]).event, forecast);
  assert.equal(conclusion([today]).event, undefined);
});

test('#4288 a date-only reset of today is named today, not by the weekday that the strip ends on', () => {
  const clock = +new Date(2026, 11, 30, 10), week = +new Date(2027, 0, 6, 9);
  const day = (locale, at, dateOnly) => tapeEventTime(locale, at, clock, false, dateOnly).text;
  // The seventh day ahead bears today's weekday.
  assert.equal(new Date(week).getDay(), new Date(clock).getDay());
  for (const [locale, today, tomorrow] of [['en', 'today', 'Thu'], ['zh-CN', '今天', '周四']]) {
    assert.equal(day(locale, clock, true), today);
    assert.equal(day(locale, +new Date(2026, 11, 30), true), today);
    assert.equal(day(locale, +new Date(2026, 11, 31), true), tomorrow);
    assert.equal(day(locale, clock, false), '10:00');
  }
});

test('#4142 the capture fixtures keep both lanes and the exact day marker on the seven-day strip', () => {
  const clock = new Date(2026, 11, 30, 10);
  for (const day of ['today', 'tomorrow']) {
    const data = teEdgeFixture('date-reset-' + day, clock.toISOString());
    const rows = quotaRows(data, +clock);
    const { ordered } = quotaEvents({ model: { data } }, rows, +clock);
    const result = tapeConclusion(ordered, rows, undefined, +clock, 0);
    assert.equal(result.event.kind, 'forecast');
    assert.equal(result.next.at, +clock + 6 * 3_600_000);
    const html = tapeHTML(data, rows, undefined, +clock, '7d', 'en', label => label.en);
    assert.match(html, /te-tape-empty-rail/);
    assert.match(html, /te-tape-forecast/);
    const mark = ordered.find(event => event.kind === 'announced');
    assert.equal(mark.at, day === 'today' ? +clock : +new Date(2026, 11, 31));
    assert.ok(html.includes(`data-tape-event="${mark.at}"`));
    if (day === 'today') assert.match(html, /data-tape-left="8px" data-tape-event=/);
  }
});

test('#4142 quiet today leads before an ordinary reset, and the month strip uses the same open window', () => {
  const clock = new Date(2026, 11, 30, 10);
  const fixture = variant => teEdgeFixture('date-reset-' + variant, clock.toISOString());
  const quiet = fixture('today-quiet');
  const rows = quotaRows(quiet, +clock);
  const { ordered } = quotaEvents({ model: { data: quiet } }, rows, +clock);
  assert.deepEqual(ordered.map(event => event.kind), ['announced', 'reset']);
  assert.equal(ordered[0].at, +clock);
  assert.equal(ordered[0].dateOnly, true);
  assert.ok(ordered[1].at > +clock);
  const result = tapeConclusion(ordered, rows, undefined, +clock, 0);
  assert.equal(result.event, ordered[0]);
  assert.equal(result.next, ordered[1]);
  const month = fixture('today-30d');
  assert.deepEqual(month, fixture('today'));
  const html = tapeHTML(month, quotaRows(month, +clock), undefined, +clock, '30d', 'en', label => label.en);
  assert.match(html, /class="te-tape-announced"[^>]*data-tape-left="8px"[^>]*data-tape-event="\d+"><svg width="12" height="12"/);
  assert.match(html, /class="te-tape-unavailable"/);
  assert.match(html, /class="te-tape-reset"/);
});

test('the monthly strip projects the announced deadline over both windows and retains their readings', () => {
  const clock = Date.parse(edgeClock);
  const day = 86_400_000;
  const data = teEdgeFixture('30d-announced-monthly');
  const [row] = quotaRows(data, clock);
  const notices = noticesFor(tapeInputs(data), row, clock, clock + 30 * day);
  assert.deepEqual(notices.map(notice => [notice.at, notice.early]), [[clock + 2 * day, true]]);
  assert.deepEqual(row.windows.map(window => [
    window.wire.role, window.remaining, window.reset, effectiveReset(window, clock, notices[0].at),
  ]), [
    ['weekly', 75, clock + 6 * day, clock + 2 * day],
    ['monthly', 0, clock + 5 * day, clock + 2 * day],
  ]);
});

test('the tape keeps ordinary weekly resets, significant returns and Go forecasts until the timeline withdraws them', () => {
  const model = { tape: tapeInputs({}) };
  for (const [state, kind, minutes] of [['normal', 'reset', 3 * 24 * 60], ['used_up', 'restore', 120], ['runs_out', 'forecast', 60]]) {
    const row = member(state);
    const { ordered } = quotaEvents({ model }, [row], now);
    assert.equal(ordered[0].kind, kind);
    assert.equal(ordered[0].at, Date.parse(minute(minutes)));
    const preview = tapeConclusion(ordered, [row], row, now, minutes * 60_000);
    assert.equal(preview.event, ordered[0]);
    assert.equal(preview.event.row, row);
    if (kind !== 'forecast') {
      const html = tapeHTML(model.tape, [row], row, now, '7d', 'en', label => label.en);
      assert.ok(html.includes(`data-tape-event="${preview.event.at}"`));
    }
  }
  const tick = Date.parse(minute(60));
  assert.equal(quotaEvents({ model }, [member('runs_out', tick)], tick).runOuts.length, 0);
});

test('the strip and navigation agree on scope, expiry and confirmations while the near forecast leads the announcement', () => {
  const row = member('runs_out');
  const reset = (id, m) => ({ id, status: 'announced', rowId: row.row.id, expiresAt: minute(90), source: {},
    schedule: { precision: 'deadline', from: minute(m), through: minute(m) } });
  const tape = tapeInputs({ details: { resetEvents: [
    { ...reset('expired', 10), expiresAt: minute(0) }, { ...reset('other', 20), planIds: ['other'] },
    reset('replaced', 30), { ...reset('confirmed', 80), confirms: 'replaced', status: 'confirmed' }, reset('live', 45),
  ] } });
  const { ordered } = quotaEvents({ model: { tape } }, [row], now);
  assert.deepEqual(ordered.map(event => event.kind), ['announced', 'forecast', 'confirmed', 'reset']);
  assert.equal(tapeConclusion(ordered, [row], undefined, now, 0).event.kind, 'forecast');
  const html = tapeHTML(tape, [row], row, now, '7d', 'en', label => label.en);
  const marks = [...html.matchAll(/class="te-tape-announced"[^>]*data-tape-event="(\d+)"/g)];
  assert.deepEqual(marks.map(match => Number(match[1])).sort(), [45, 80].map(m => Date.parse(minute(m))));
});

test('negotiated events keep the main tape time, window and estimate marker for each quota fixture', () => {
  for (const state of ['normal', 'used_up', 'runs_out']) {
    const { row, account, display } = table.cases.find(entry => entry.name === state + ' over ' + state);
    const project = events => {
      const tool = { ...row, surfaces: ['dock'], accounts: [{ ...account, quotaDisplay: [{ ...display[0], events }] }] };
      const rows = quotaRows({ projection: { rows: [tool] }, subscriptions: [] }, now);
      return quotaEvents({ model: { tape: tapeInputs({}) } }, rows, now).ordered;
    };
    const legacy = project(undefined);
    const candidates = legacy.map(event => ({
      kind: event.kind, windowId: event.window?.wire.id, at: new Date(event.at).toISOString(),
      expiresAt: new Date(event.at).toISOString(), priority: event.kind === 'forecast' ? 1 : 0,
      status: event.kind === 'forecast' ? 'estimated' : 'confirmed',
    }));
    const facts = event => [event.kind, event.at, event.window?.wire.id, isTapeEstimate(event)];
    assert.deepEqual(project(candidates).map(facts), legacy.map(facts), state);
  }
});

test('displayEventsV1 takes only live Go candidates from the selected account and preserves a negotiated empty list', () => {
  const candidate = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/RowsDisplayEventCandidate.json', import.meta.url)));
  const { row, account, display } = table.cases.find(entry => entry.name === 'runs_out over runs_out');
  const project = (events, at = now) => {
    const quotaDisplay = [{ ...display[0], events }, ...display.slice(1)];
    const tool = { ...row, surfaces: ['dock'], accounts: [{ ...account, quotaDisplay }] };
    const rows = quotaRows({ projection: { rows: [tool] }, subscriptions: [] }, at);
    const { ordered } = quotaEvents({ model: { tape: tapeInputs({}) } }, rows, at);
    return { rows, ordered, event: tapeConclusion(ordered, rows, undefined, at, 0).event };
  };
  const notice = { kind: 'announced', status: 'announced', priority: 2, at: minute(45), expiresAt: minute(2) };
  const { rows, event, ordered } = project([candidate, notice]);
  assert.equal('events' in rows[0].display, false);
  assert.equal(ordered.length, 2);
  assert.equal(event.window.wire.id, candidate.windowId);
  assert.equal(event.at, Date.parse(candidate.at));
  assert.equal(event.row, rows[0]);
  assert.equal(event.priority, candidate.priority);
  assert.equal(isTapeEstimate(event), true);
  assert.equal(quotaDeadline(rows, now), Date.parse(notice.expiresAt));
  assert.equal(project([candidate, notice], Date.parse(notice.expiresAt)).ordered.length, 1);
  assert.equal(project([candidate], Date.parse(candidate.expiresAt)).ordered.length, 0);
  assert.equal(project([]).ordered.length, 0);
  assert.equal(project(undefined).ordered.length, 2);
});

test('#4196 displayEventsV1 keeps a date at the left edge until local midnight', () => {
  const { row, account, display } = table.cases.find(entry => entry.name === 'runs_out over runs_out');
  const start = new Date(2026, 2, 8);
  const end = new Date(2026, 2, 9);
  const notice = { kind: 'announced', status: 'announced', priority: 2, dateOnly: true,
    at: start.toISOString(), expiresAt: end.toISOString() };
  const events = (at, candidate = notice) => {
    const quotaDisplay = [{ ...display[0], events: [candidate] }];
    const tool = { ...row, surfaces: ['dock'], accounts: [{ ...account, quotaDisplay }] };
    const rows = quotaRows({ projection: { rows: [tool] }, subscriptions: [] }, +at);
    return quotaEvents({ model: null }, rows, +at).ordered.map(event => event.at);
  };
  for (const at of [start, new Date(2026, 2, 8, 12), new Date(2026, 2, 8, 23, 59)]) {
    assert.deepEqual(events(at), [+at]);
  }
  assert.deepEqual(events(end), []);
  assert.deepEqual(events(new Date(2026, 2, 8, 12), { ...notice, kind: 'confirmed', status: 'confirmed', priority: 0 }), []);
  assert.deepEqual(events(start, { ...notice, dateOnly: false }), []);
  assert.deepEqual(events(new Date(2026, 2, 8, 12), { ...notice, expiresAt: new Date(2026, 2, 8, 11).toISOString() }), []);
});

test('#4196 the capture clock uses negotiated candidates for today and omits a confirmation', () => {
  const clock = new Date(2026, 11, 30, 10);
  for (const variant of ['today', 'today-30d', 'confirmed-today']) {
    const data = teEdgeFixture('capture-date-reset-' + variant, clock.toISOString());
    const rows = quotaRows(data, +clock);
    assert.ok(rows[0].eventCandidates);
    assert.equal(rows[0].eventCandidates.some(event => event.dateOnly), variant !== 'confirmed-today');
    const { ordered } = quotaEvents({ model: { data } }, rows, +clock);
    const marks = ordered.filter(event => event.dateOnly);
    if (variant === 'confirmed-today') {
      assert.deepEqual(marks, []);
    } else {
      assert.deepEqual(marks.map(event => event.at), [+clock]);
      assert.equal(tapeConclusion(ordered, rows, undefined, +clock, 0).event, marks[0]);
    }
  }
});
