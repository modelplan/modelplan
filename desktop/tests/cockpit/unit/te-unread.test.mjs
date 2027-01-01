// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCautionMemory } from '../../../cockpit/.tmp/compiled/src/caution-ack.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { appearance, sampleWithDetails } from '../fixture.mjs';

linkCompiledStudy();
globalThis.document ??= { documentElement: {} };
const { act } = await import('../../../cockpit/.tmp/compiled/src/skins/te/input.js');
const { paintReminderKey } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/reminders.js');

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
  assert.deepEqual(reminders.filter(item => item.member === account.subscriptionRef)
    .map(item => [item.sentence, item.unreadID]), [
    ['Codex 5-hour quota down to 20% · back in 30m', id],
    ['Codex 5-hour quota down to 41% · back in 30m', undefined],
  ]);
});
