// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCautionMemory } from '../../../cockpit/.tmp/compiled/src/caution-ack.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { appearance, sampleWithDetails } from '../fixture.mjs';

linkCompiledStudy();
globalThis.document ??= { documentElement: {} };
const { act } = await import('../../../cockpit/.tmp/compiled/src/skins/te/input.js');
const { paintReminderKey, remindersHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/reminders.js');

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
    refresh: () => paintReminderKey(c, now) };
  const check = () => {
    const result = c.refresh();
    assert.equal(key.dataset.unread, '1');
    const item = result.reminders.find(item => item.unreadID === id);
    assert.equal(item.quota.remaining, 15);
    assert.equal(item.at, Date.parse(observedAt));
    const rows = remindersHTML(c, result, now, []).split('</li>');
    assert.ok(rows.some(html => html.includes('data-unread="true"') && html.includes('15%')));
    if (!weekly.current) {
      const stale = result.reminders.find(item => item.kind === 'stale' && item.member === account.subscriptionRef);
      assert.equal(stale.level, 'grey');
      assert.equal(stale.failure?.lastSuccessfulAt ?? stale.at, Date.parse(observedAt));
    }
  };
  check();
  row.state = 'stale';
  account.valueState = 'retained';
  weekly.current = false;
  for (const minutes of [5, 15]) {
    now = Date.parse(observedAt) + minutes * 60000;
    account.lastFailure = { code: 'timeout', at: new Date(now).toISOString() };
    check();
    now += 60000;
    account.lastFailure = null;
    check();
  }
  act(c, 'alerts');
  act(c, 'alerts');
  assert.deepEqual(batches, [[id]]);
  data.projection.unread.records = [];
  const result = c.refresh();
  assert.equal(key.dataset.unread, '0');
  assert.ok(!result.reminders.some(item => item.quota && item.member === account.subscriptionRef));
  data.projection.unread.records = [record];
  now = Date.parse(expiresAt);
  assert.equal(c.refresh().unreadCount, 0, 'a retained reminder expires at the engine deadline');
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

  const batches = [];
  const key = { dataset: {}, setAttribute() {}, querySelector: () => null, focus() {} };
  const glass = { cloneNode: () => ({}) };
  const c = { root: { dataset: {}, hasAttribute: () => false }, active: true, top: glass, lower: glass, alerts: false, appearance,
    legends: new Map(), text: () => 'Alerts', get: () => key, rows: [], pages: { models: {} },
    screenPage: 0, model: { data }, redBelow: 15,
    reminderMemory: createCautionMemory(() => assert.fail('TE sent local caution identities')),
    actions: { acknowledgeUnread: ids => batches.push(ids) },
    refresh: () => paintReminderKey(c, now) };

  assert.equal(c.refresh().unreadCount, 0, 'a display without the negotiated feed has no unread state');
  data.projection.unread = { records: [first] };
  assert.equal(c.refresh().unreadCount, 1);
  act(c, 'alerts');
  assert.deepEqual(batches, []);
  account.windows.push(daily);
  data.projection.unread.records.push(next);
  assert.equal(c.refresh().unreadCount, 2);
  act(c, 'alerts');
  assert.deepEqual(batches, [[first.id]]);
  assert.equal(c.refresh().unreadCount, 2, 'sending a request leaves the lamp lit');
  data.projection.unread.records = [next];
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
  assert.deepEqual(reminders.filter(item => item.member === account.subscriptionRef && item.quota)
    .map(item => [item.quota.remaining, item.unreadID]), [[20, id], [41, undefined]]);
});
