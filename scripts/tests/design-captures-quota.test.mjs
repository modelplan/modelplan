// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { definitions } from '../../desktop/cockpit/generated/wire.ts';
import { conforms } from '../../desktop/cockpit/src/schema.ts';
import { teEdgeFixture } from '../../desktop/tests/cockpit/te-edge-fixture.mjs';
import { plan, readCaptures } from '../design-captures-plan.mjs';

test('#4205 pictures both Quota views in both finishes and languages', () => {
  const result = plan('Design-captures: 4205-te-quota', readCaptures());
  assert.equal(result.error, undefined);
  assert.equal(result.npm, true);
  const [scene] = result.scenarios;
  const file = scene.harnessFiles.find(path => path.endsWith('DesignCapture4205.swift'));
  const harness = readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  assert.ok(harness.includes('func ' + scene.filter.split('/')[1] + '()'));
  assert.match(harness, /edgeDeck\(capture, area: "quota-verdict".*\s+freezeClock: true\)/);
  const shared = scene.harnessFiles.find(path => path.endsWith('DesignCapture2487.swift'));
  const deck = readFileSync(new URL('../../' + shared, import.meta.url), 'utf8');
  assert.match(deck, /let fixedClock = freezeClock \|\|/);
  assert.match(deck, /DateComponents\(year: 2026, month: 12, day: 30, hour: 10\)/);
  assert.match(deck, /page\.verificationNoWindowClock = \{ milliseconds \}/);
  const pictures = [...harness.matchAll(/page\.image\("([\w-]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(pictures, ['deck-quota-all', 'deck-quota-one']);
  assert.deepEqual(scene.outputs, ['manifest.json', ...pictures.flatMap(name =>
    ['silver', 'black'].flatMap(finish => ['en-US', 'zh-CN'].map(locale => `${name}-${finish}-${locale}.png`)))]);
});

test('#4205 the engine response carries an hour forecast, paid use, a late reading and past weeks', () => {
  const clock = new Date(2026, 11, 30, 10);
  const data = teEdgeFixture('quota-verdict', clock.toISOString());
  assert.ok(conforms(JSON.parse(JSON.stringify(data)), { $ref: '#/$defs/CockpitData' }, definitions));
  const [codex, claude, cursor, gemini] = data.projection.rows.map(row => row.accounts[0]);
  for (const [index, row] of data.projection.rows.entries()) {
    const account = row.accounts[0];
    assert.deepEqual(data.subscriptions[index].accounts[0].account, account);
    assert.ok(Date.parse(account.observedAt) <= clock && clock < Date.parse(account.quotaDisplay[1].from));
  }
  assert.deepEqual([codex, claude, cursor, gemini].map(account => account.quotaDisplay[0].conclusion.state),
    ['runs_out', 'used_up', 'lasts', 'cannot_tell']);
  assert.deepEqual(codex.quotaDisplay[0].conclusion.span, { count: 18, unit: 'hours' });
  assert.equal(claude.quotaDisplay[0].conclusion.payAsYouGo, true);
  const days = data.history.quotaDays.find(entry => entry.subscriptionRef === codex.subscriptionRef);
  assert.equal(days.days.at(-1).since, new Date(2026, 11, 30, 9, 10).toISOString());
  assert.deepEqual(days.days.map(day => day.day), ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30']);
  assert.equal(days.days.at(-1).today, true);
  assert.equal(days.days.length, 4);
  const weeks = data.history.cycles.find(entry => entry.subscriptionRef === codex.subscriptionRef);
  assert.deepEqual(weeks.pastQuotaWeeks, { state: 'some_ran_out', counted: 8, ranOut: 3, lasted: 5, averageLeft: 35 });
});
