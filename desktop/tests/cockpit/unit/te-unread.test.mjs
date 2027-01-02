// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCautionMemory } from '../../../cockpit/.tmp/compiled/src/caution-ack.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { appearance, sampleWithDetails } from '../fixture.mjs';
import { failed, quotaTimeline, withQuotaDisplay } from '../quota-display-fixture.mjs';
import { teEdgeFixture, edgeClock } from '../te-edge-fixture.mjs';
import { LOCALES, readTable, wordsOf } from '../page-states-fixture.mjs';
import { after, scene, SEEN_0920, sub, win } from '../quota-states-fixture.mjs';

linkCompiledStudy();
globalThis.document ??= { documentElement: {} };
const { act } = await import('../../../cockpit/.tmp/compiled/src/skins/te/input.js');
const { paintReminderKey, remindersHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/reminders.js');
const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/display/quota.js');
const { quotaRowsHTML } = await import('../quota-page-fixture.mjs');
const { teCopy, teCountdown } = await import('../../../cockpit/.tmp/compiled/src/strings/te/common.js');
const { cautionItems } = await import('../../../cockpit/.tmp/compiled/src/caution.js');

test('#4632 a failed refresh and a pending retry keep the weekly reminder until the engine acknowledges it', () => {
  const data = sampleWithDetails();
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  const observedAt = '2027-01-01T12:00:00Z';
  const validUntil = '2027-01-01T12:10:00Z';
  const expiresAt = '2027-01-01T13:00:00Z';
  const weekly = { ...account.windows[0], id: 'weekly', role: 'weekly', current: true, full: false,
    remainingPercent: 15, observedAt, validUntil, resetsAt: expiresAt, displayUntil: expiresAt };
  Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
  Object.assign(account, { valueState: 'current', observedAt, freshUntil: validUntil, windows: [weekly] });
  const id = 'a'.repeat(32);
  const record = { id, source: row.id, subscriptionRef: account.subscriptionRef,
    windowId: weekly.id, severity: 'critical', expiresAt };
  data.projection.unread = { records: [record] };

  const batches = [];
  const key = { dataset: {}, setAttribute() {}, querySelector: () => null, focus() {} };
  const glass = { cloneNode: () => ({}) };
  let now = Date.parse(observedAt);
  const c = { root: { dataset: {}, hasAttribute: () => false }, active: true, top: glass, lower: glass, alerts: false,
    appearance, legends: new Map(), text: () => 'Alerts', get: () => key, rows: [], pages: { models: {} },
    screenPage: 0, model: { data }, redBelow: 25, actions: { acknowledgeUnread: ids => batches.push(ids) },
    refresh: () => {
      const view = paintReminderKey(c, now);
      if (c.alerts) remindersHTML(c, view, now, []);
      return view;
    } };
  Object.assign(c, { range: '7d', models: [], tapeOffset: 0, showUsed: false, page: 0,
    local: value => value.en, shortTime: at => new Date(at).toISOString().slice(11, 16),
    text: key => teCopy.en[key], since: minutes => teCountdown('en', minutes) });
  const check = () => {
    account.quotaDisplay = quotaTimeline(row, account, [], now);
    c.rows = quotaRows(data, now);
    const result = c.refresh();
    assert.equal(key.dataset.unread, '1');
    assert.match(key.innerHTML, /class="te-reminder-lamp"/);
    assert.equal(key.title, '1 unread');
    const items = cautionItems(data, now, c.redBelow, undefined, true);
    const item = items.find(item => item.unreadID === id);
    assert.equal(item.quota.remaining, 15);
    assert.equal(item.at, Date.parse(observedAt));
    const displayed = result.reminders.find(item => item.unreadID === id);
    assert.equal(displayed.level, 'red');
    assert.equal(displayed.date.datetime, new Date(observedAt).toISOString());
    const rows = remindersHTML(c, result, now, []).split('</li>');
    const quota = rows.find(html => html.includes(`data-unread-id="${id}"`));
    assert.match(quota, /data-level="red".*data-unread="true"/);
    assert.match(quota, /15%/);
    const time = new Date(observedAt);
    const clock = time.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    assert.ok(quota.includes(`<time datetime="${time.toISOString()}">${clock}</time>`));
    const column = quotaRowsHTML(c, undefined, c.rows.filter(r => r.id === account.subscriptionRef), now, true);
    assert.match(column, /class="te-home-quota-cell" role="cell"><span class="te-value(?: te-secondary)?"/);
    assert.doesNotMatch(column, /(?:red|amber|wash|tint)\b|background(?:-color)?:|data-(?:caution|level|severity)=/);
    if (!weekly.current) {
      const stale = items.find(item => item.kind === 'stale' && item.member === account.subscriptionRef);
      assert.equal(stale.level, 'grey');
      assert.equal(stale.failure?.lastSuccessfulAt ?? stale.at, Date.parse(observedAt));
      if (account.lastFailure) {
        assert.match(rows[rows.indexOf(quota) + 1], /data-level="grey".*<small>Last successful read 12:00<\/small>/s);
        assert.match(column, /class="te-reading stale te-quota-home-row"/);
        assert.match(column, /class="te-value te-secondary"/);
        assert.match(column, /data-remaining="15"/);
        assert.doesNotMatch(column, /data-reading-value=/);
      }
    }
  };
  check();
  row.state = 'stale';
  account.valueState = 'retained';
  weekly.current = false;
  for (const minutes of [5, 15]) {
    now = Date.parse(observedAt) + minutes * 60000;
    account.lastFailure = failed(row.id, 'timeout', new Date(now).toISOString());
    check();
    now += 60000;
    account.lastFailure = null;
    check();
  }
  act(c, 'alerts');
  act(c, 'alerts');
  assert.deepEqual(batches, [[id]]);
  const beforeRead = quotaRowsHTML(c, undefined, c.rows, now, true);
  data.projection.unread.records = [];
  const result = c.refresh();
  assert.equal(key.dataset.unread, '0');
  assert.equal(quotaRowsHTML(c, undefined, c.rows, now, true), beforeRead,
    'acknowledging the reminder changes the lamp without changing the quota columns');
  assert.ok(!result.reminders.some(item => item.member === account.subscriptionRef && item.level === 'red'));
  data.projection.unread.records = [record];
  now = Date.parse(expiresAt);
  assert.equal(c.refresh().unreadCount, 0, 'a retained reminder expires at the engine deadline');
});

test('a kept weekly reminder keeps the time of its own reading, not of a later partial refresh (#4635)', () => {
  const observedAt = '2027-01-01T12:00:00Z', refreshedAt = '2027-01-01T12:05:00Z', expiresAt = '2027-01-01T13:00:00Z';
  for (const valueState of ['current', 'retained']) {
    const data = sampleWithDetails();
    const [row] = data.projection.rows;
    const [account] = row.accounts;
    const weekly = { ...account.windows[0], id: 'weekly', role: 'weekly', current: true, full: false,
      remainingPercent: 15, observedAt, validUntil: expiresAt, resetsAt: expiresAt, displayUntil: expiresAt };
    Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
    // The reply five minutes later brought the account up to date without this window.
    Object.assign(account, { valueState, observedAt: refreshedAt, freshUntil: expiresAt, windows: [weekly] });
    const id = 'a'.repeat(32);
    data.projection.unread = { records: [{ id, source: row.id, subscriptionRef: account.subscriptionRef,
      windowId: weekly.id, severity: 'critical', expiresAt }] };
    const item = cautionItems(data, Date.parse(refreshedAt), 25, undefined, true).find(item => item.unreadID === id);
    assert.equal(item.at, Date.parse(observedAt), valueState);
  }
});

test('#4632 the retained forecast shows the weekly reading and last successful time in both languages', () => {
  const clock = after(5, SEEN_0920);
  const now = Date.parse(clock);
  const weekly = win('week', { left: 70 });
  const tool = sub('codex', { windows: [weekly], observed: SEEN_0920, failure: 'network' });
  const runOut = after(60, clock);
  const data = withQuotaDisplay(scene([tool], { now: clock, forecasts: { codex: { week: runOut } } }).data);
  const id = 'a'.repeat(32);
  data.projection.unread = { records: [{ id, source: tool.id, subscriptionRef: tool.ref,
    windowId: weekly.kind, severity: 'warning', expiresAt: runOut }] };
  const table = readTable('alerts');
  for (const locale of LOCALES) {
    const key = { dataset: {}, setAttribute() {}, querySelector: () => null };
    const c = { root: { dataset: {} }, active: true, alerts: false, appearance: { ...appearance, locale },
      text: () => 'Alerts', get: () => key, legends: new Map(), rows: quotaRows(data, now), model: { data },
      redBelow: 25, shortTime: at => new Date(at).toISOString().slice(11, 16) };
    const result = paintReminderKey(c, now);
    assert.equal(result.unreadCount, 1);
    assert.equal(c.rows[0].stale, true);
    assert.equal(c.rows[0].windows[0].runOut, null);
    assert.equal(c.rows[0].windows[0].pace, null);
    const row = remindersHTML(c, result, now, []).split('</li>').find(html => html.includes(`data-unread-id="${id}"`));
    assert.match(row, /data-level="amber".*data-unread="true" data-forecast="false"/);
    assert.ok(row.includes(wordsOf(table, 'alerts-kept-reading-forecast', locale)[0]), row);
    assert.doesNotMatch(row, /<time |<i aria-hidden="true">!/);
  }
});

test('#4632 the capture fixtures carry the retained reminder and the running session on a red quota', () => {
  const now = Date.parse(edgeClock);
  for (const name of ['alerts-retained-unread', 'deck-retained-unread', 'alerts-retained-forecast-advice']) {
    const data = teEdgeFixture(name);
    const [kept] = quotaRows(data, now);
    const forecast = name === 'alerts-retained-forecast-advice';
    assert.equal(kept.stale, true);
    assert.equal(kept.windows[0].remaining, forecast ? 65 : 15);
    const items = cautionItems(data, now, 25, undefined, true);
    const reminder = items.find(item => item.unreadID === data.projection.unread.records[0].id);
    assert.equal(reminder.level, forecast ? 'amber' : 'red');
    assert.equal(reminder.member, kept.id);
    if (forecast) {
      const [session] = data.details.sessions;
      assert.ok(items.some(item => item.member === session.subscriptionRef && item.level === 'red'));
      assert.ok(items.some(item => item.member === session.subscriptionRef && item.topic === 'advice'));
    }
  }
});

test('#4635 the capture fixture dates its reminder at the week\'s reading, before the account\'s', () => {
  const data = teEdgeFixture('alerts-partial-refresh');
  const [account] = data.projection.rows[0].accounts, [weekly] = account.windows;
  assert.equal(account.valueState, 'current');
  assert.ok(Date.parse(weekly.observedAt) < Date.parse(account.observedAt));
  const reminder = cautionItems(data, Date.parse(edgeClock), 25, undefined, true)
    .find(item => item.unreadID === data.projection.unread.records[0].id);
  assert.equal(reminder.level, 'red');
  assert.equal(reminder.at, Date.parse(weekly.observedAt));
});

test('#4224 a format failure offers one check only when the updater has no known offer', () => {
  const clock = after(5, SEEN_0920);
  const now = Date.parse(clock);
  const tool = sub('codex', { windows: [win('week', { left: 70 })], observed: SEEN_0920, failure: 'schema_changed' });
  const data = withQuotaDisplay(scene([tool], { now: clock }).data);
  for (const locale of LOCALES) {
    const key = { dataset: {}, setAttribute() {}, querySelector: () => null };
    const c = { root: { dataset: {} }, active: true, alerts: true, appearance: { ...appearance, locale, teCanUpdate: true },
      text: name => teCopy[locale][name], get: () => key, legends: new Map(), rows: quotaRows(data, now), model: { data },
      redBelow: 25, shortTime: at => new Date(at).toISOString().slice(11, 16) };
    const render = () => remindersHTML(c, paintReminderKey(c, now), now, []);
    const check = render();
    assert.ok(check.includes(wordsOf(readTable('alerts'), 'alerts-format-failed', locale)[0]));
    assert.match(check, /data-act="update"/);
    assert.doesNotMatch(check, /data-act="reminder-settings"/);
    c.updateAvailable = true;
    assert.match(render(), /data-act="reminder-settings"/);
    assert.doesNotMatch(render(), /data-act="update"/);
    c.updateAvailable = false;
    c.appearance.teCanUpdate = false;
    assert.match(render(), /data-act="reminder-settings"/);
    assert.doesNotMatch(render(), /data-act="update"/);
  }
});

test('#4224 the closing hint follows the unread count in both languages', () => {
  const table = readTable('alerts');
  for (const locale of LOCALES) {
    const words = name => wordsOf(table, name, locale);
    const c = { alerts: true, appearance: { ...appearance, locale }, text: key => teCopy[locale][key] };
    const id = 'a'.repeat(32);
    const row = { sentence: 'Weekly', unreadID: id, level: 'red', linkEnd: 0, forecast: false };
    const view = { reminders: [row], unreadCount: 1, unreadLabel: '1' };
    const html = remindersHTML(c, view, 0, []);
    for (const word of words('alerts-open')) assert.ok(html.includes(word), word);
    assert.deepEqual(c.openedAlertIDs, [id]);
    row.unreadID = undefined;
    const read = remindersHTML(c, { ...view, unreadCount: 0 }, 0, []);
    assert.ok(read.includes(locale === 'en' ? 'All read' : '全部已读'));
    assert.ok(read.includes(locale === 'en' ? 'Press Alerts again to close' : '再按「提醒」收起'));
    assert.doesNotMatch(read, /te-alert-note/);
    assert.ok(!read.includes(words('alerts-open')[0]));
    const empty = remindersHTML(c, { ...view, reminders: [], unreadCount: 0 }, 0, []);
    assert.ok(empty.includes(words('alerts-empty')[0]));
    assert.ok(empty.includes(locale === 'en' ? 'Press Alerts again to close' : '再按「提醒」收起'));
    assert.doesNotMatch(empty, /te-alert-note/);
  }
});

test('TE uses the opening engine IDs and waits for the engine to change the lamp', () => {
  const now = Date.parse('2026-11-04T12:30:00Z');
  const data = sampleWithDetails();
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  const expiresAt = '2026-11-04T13:00:00Z';
  const weekly = { ...account.windows[0], id: 'week', role: 'weekly', current: true, full: false,
    remainingPercent: 45, resetsAt: expiresAt, validUntil: expiresAt };
  const daily = { ...weekly, id: 'daily', role: 'daily' };
  Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
  Object.assign(account, { valueState: 'current', observedAt: '2026-11-04T12:25:00Z',
    freshUntil: expiresAt, windows: [weekly] });
  const first = { id: 'a'.repeat(32), source: row.id, subscriptionRef: account.subscriptionRef,
    windowId: weekly.id, severity: 'warning', expiresAt };
  const next = { ...first, id: 'b'.repeat(32), windowId: daily.id };
  const undrawn = { ...first, id: 'c'.repeat(32), windowId: 'not-on-the-list' };

  const batches = [];
  const key = { dataset: {}, setAttribute() {}, querySelector: () => null, focus() {} };
  const glass = { cloneNode: () => ({}) };
  const c = { root: { dataset: {}, hasAttribute: () => false }, active: true, top: glass, lower: glass, alerts: false, appearance,
    legends: new Map(), text: () => 'Alerts', get: () => key, rows: [], pages: { models: {} },
    screenPage: 0, model: { data }, redBelow: 15,
    reminderMemory: createCautionMemory(() => assert.fail('TE sent local caution identities')),
    actions: { acknowledgeUnread: ids => batches.push(ids) },
    refresh: () => {
      const view = paintReminderKey(c, now);
      if (c.alerts) remindersHTML(c, view, now, []);
      return view;
    } };

  assert.equal(c.refresh().unreadCount, 0, 'a display without the negotiated feed has no unread state');
  data.projection.unread = { records: [first] };
  assert.equal(c.refresh().unreadCount, 1);
  act(c, 'alerts');
  assert.deepEqual(batches, []);
  account.windows.push(daily);
  data.projection.unread.records.push(next, undrawn);
  const updated = c.refresh();
  assert.equal(updated.unreadCount, 2);
  assert.ok(!remindersHTML(c, updated, now, []).includes(undrawn.id));
  assert.deepEqual(c.openedAlertIDs, [first.id]);
  act(c, 'alerts');
  assert.deepEqual(batches, [[first.id]]);
  assert.equal(c.refresh().unreadCount, 2, 'sending a request leaves the lamp lit');
  data.projection.unread.records = [next, undrawn];
  assert.equal(c.refresh().unreadCount, 1);
  act(c, 'alerts');
  act(c, 'alerts');
  assert.deepEqual(batches, [[first.id], [next.id]]);
  data.projection.unread.records = [];
  assert.equal(c.refresh().unreadCount, 0);
});

test('#4347 a quota between 25 and 50 % is listed as read beside an unread one', () => {
  const now = Date.parse('2026-11-04T12:30:00Z');
  const expiresAt = '2026-11-04T13:00:00Z';
  const data = sampleWithDetails();
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  // The two readings of the packaged walkthrough's verified account that the Deck lists.
  const low = { ...account.windows[0], id: 'low', role: 'weekly', current: true, full: false,
    remainingPercent: 20, resetsAt: expiresAt, validUntil: expiresAt };
  const middle = { ...low, id: 'middle', remainingPercent: 41 };
  Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
  Object.assign(account, { valueState: 'current', observedAt: '2026-11-04T12:25:00Z',
    freshUntil: expiresAt, windows: [low, middle] });
  const id = 'a'.repeat(32);
  data.projection.unread = { records: [{ id, source: row.id, subscriptionRef: account.subscriptionRef,
    windowId: low.id, severity: 'critical', expiresAt }] };
  const key = { dataset: {}, setAttribute() {}, querySelector: () => null };
  const c = { root: { dataset: {} }, active: true, alerts: false, appearance, text: () => 'Alerts', get: () => key,
    legends: new Map(), rows: [], model: { data }, redBelow: 25 };
  const { reminders, unreadCount } = paintReminderKey(c, now);
  assert.equal(unreadCount, 1);
  assert.deepEqual(reminders.filter(item => item.member === account.subscriptionRef)
    .map(item => [item.sentence, item.unreadID]), [
    ['Codex 5-hour quota down to 20% · resets in 30m', id],
    ['Codex 5-hour quota down to 41% · resets in 30m', undefined],
  ]);
});
