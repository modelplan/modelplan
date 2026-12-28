// SPDX-License-Identifier: MIT
// #3284: the web Glance is gone. The Deck keeps its own list of tape events (#2067).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { edgeClock, teEdgeFixture } from '../te-edge-fixture.mjs';

linkCompiledStudy();
const src = '../../../cockpit/.tmp/compiled/src/';
const { effectiveReset, noticesFor, quotaEvents, tapeConclusion, tapeInputs } = await import(src + 'display/events.js');
const { quotaRows } = await import(src + 'skins/te/quota.js');
const { tapeHTML } = await import(src + 'skins/te/tape.js');
const table = JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json', import.meta.url)));
const now = Date.parse(table.now);
const minute = m => new Date(now + m * 60_000).toISOString();

function member(state, instant = now) {
  const { row, account, display } = table.cases.find(entry => entry.name === state + ' over ' + state);
  const tool = { ...row, name: { en: state, zh: state }, surfaces: ['dock'], accounts: [{ ...account, quotaDisplay: display }] };
  return quotaRows({ projection: { rows: [tool] }, subscriptions: [] }, instant)[0];
}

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
