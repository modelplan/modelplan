// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { definitions } from '../../desktop/cockpit/generated/wire.ts';
import { conforms } from '../../desktop/cockpit/src/schema.ts';
import { teEdgeFixture } from '../../desktop/tests/cockpit/te-edge-fixture.mjs';
import { quotaPictureLabels } from '../../desktop/tests/cockpit/te-quota-capture-fixture.mjs';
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
  assert.match(harness, /initialRange: \.sevenDays,\s+showUsed: state == "show-used"/);
  const shared = scene.harnessFiles.find(path => path.endsWith('DesignCapture2487.swift'));
  const deck = readFileSync(new URL('../../' + shared, import.meta.url), 'utf8');
  assert.match(deck, /let fixedClock = freezeClock \|\|/);
  assert.match(deck, /coordinator\.rangeState\?\.select\(initialRange\)/);
  assert.match(deck, /showUsedPercent: area == "quota-counted-used" \|\| showUsed/);
  assert.match(deck, /DateComponents\(year: 2026, month: 12, day: 30, hour: 10\)/);
  assert.match(deck, /page\.verificationNoWindowClock = \{ milliseconds \}/);
  const pictures = [...harness.matchAll(/page\.image\("([\w-]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(pictures, [
    'deck-quota-all', 'deck-quota-one', 'deck-quota-all-used-up', 'deck-quota-one-used-up',
    'deck-quota-all-used-up-models', 'deck-quota-one-used-up-paid', 'deck-quota-all-forecast-line',
    'deck-quota-all-forecast-line-claude', 'deck-quota-all-monthly', 'deck-quota-all-monthly-one',
    'deck-quota-one-incomplete', 'deck-quota-one-incomplete-nothing', 'deck-quota-one-incomplete-no-reading',
    'deck-quota-one-incomplete-past', 'deck-quota-one-show-used', 'deck-quota-one-reserve',
    'deck-quota-one-reserve-end', 'deck-quota-one-api-spend', 'deck-quota-preview-left', 'deck-quota-preview-used',
    'deck-quota-one-days-late', 'deck-quota-one-days-all-late', 'deck-quota-one-days-widest',
    'deck-quota-one-today-failed', 'deck-quota-one-today-failed-late', 'deck-quota-all-model-unknown',
  ]);
  const morning = new Date(2026, 11, 30, 10).toISOString();
  const states = [...harness.matchAll(/draw\("([\w-]+)"(?:, at: failedAt)?\)/g)].map(match => match[1]);
  assert.deepEqual(states, ['used-up', 'models', 'paid', 'forecast', 'forecast-claude', 'monthly',
    'history', 'show-used', 'reserve', 'api-spend', 'preview', 'days-late', 'days-all-late', 'days-widest',
    'today-failed', 'today-failed-late', 'model-unknown']);
  for (const locale of ['en-US', 'zh-CN']) {
    const labels = quotaPictureLabels(locale);
    for (const [, key] of harness.matchAll(/labels\.(\w+)/g)) assert.ok(labels[key], key);
    assert.equal(labels.shortName, teEdgeFixture('quota-4205-forecast', morning).projection.rows[0].name.en);
    assert.equal(labels.longName, teEdgeFixture('quota-4205-forecast-claude', morning).projection.rows[0].name.en);
  }
  for (const state of states) {
    const clock = state.startsWith('today-failed') ? new Date(2026, 11, 30, 14, 5).toISOString() : morning;
    const data = teEdgeFixture('quota-4205-' + state, clock);
    assert.ok(conforms(JSON.parse(JSON.stringify(data)), { $ref: '#/$defs/CockpitData' }, definitions), state);
    assert.ok(data.history.usage, state);
    // The days listed beside a total never come to more than it, also where one of them is incomplete.
    for (const { days, usedPercent } of data.history.quotaDays ?? []) {
      assert.ok(days.reduce((sum, day) => sum + (day.usedPercent ?? 0), 0) <= usedPercent, state);
    }
    const late = data.history.quotaDays?.[0]?.days.map(day => day.state === 'since');
    if (['days-all-late', 'days-widest'].includes(state)) assert.deepEqual(late, [true, true, true, false], state);
    if (state === 'today-failed-late') assert.deepEqual(late, [false, false, false, true], state);
    for (const [index, row] of data.projection.rows.entries()) {
      const account = row.accounts[0];
      assert.deepEqual(data.subscriptions[index].accounts[0].account, account, state);
      assert.ok(Date.parse(account.observedAt) <= Date.parse(clock), state);
      const current = account.quotaDisplay.findLast(entry => !entry.from || Date.parse(entry.from) <= Date.parse(clock));
      if (row.id === 'gemini' && account.lastFailure) {
        assert.equal(current.state, 'failed', state);
        assert.equal(current.windows.length, 0, state);
        assert.equal(current.conclusion, undefined, state);
      } else if (state.startsWith('today-failed')) {
        assert.equal(current.state, 'failed');
        assert.equal(current.windows[0].state, 'failed');
        assert.equal(account.windows[0].observedAt, new Date(2026, 11, 30, 14).toISOString());
        assert.equal(data.history.quotaDays[0].days.at(-1).usedPercent, 12);
      } else if (state === 'api-spend') {
        assert.equal(account.kind, 'api');
        assert.equal(account.credits, null);
        assert.equal(current.balance, undefined);
      } else {
        assert.equal(current, account.quotaDisplay[0], state);
        assert.ok(current.conclusion, state);
        assert.ok(Date.parse(clock) < Date.parse(account.quotaDisplay[1].from), state);
      }
    }
  }
  assert.deepEqual(scene.outputs, ['manifest.json', ...pictures.flatMap(name =>
    ['silver', 'black'].flatMap(finish => ['en-US', 'zh-CN'].map(locale => `${name}-${finish}-${locale}.png`)))]);
});

test('#4205 a picture leaves the tape in its preview', async () => {
  const read = path => readFileSync(new URL('../../desktop/' + path, import.meta.url), 'utf8');
  // The script the Mac runs before each picture, to let the page come to rest.
  const script = /callAsyncJavaScript\("(await document\.fonts\.ready;[^"]*)"/
    .exec(read('native/tools/ci/design-capture-pilot/DesignCapture2487.swift'))[1].replace('\\(held)', 'false');
  const idle = Number(/\bRETURN = ([\d_]+)/.exec(read('cockpit/src/skins/te/tape-input.ts'))[1].replaceAll('_', ''));
  const animation = (endTime, finished) => ({ effect: { getComputedTiming: () => ({ endTime }) }, finished });
  let drawn = false;
  const never = new Promise(() => {});
  const document = { fonts: { ready: Promise.resolve() }, getAnimations: () => [
    animation(220, new Promise(done => setImmediate(() => { drawn = true; done(); }))),
    animation(idle, never),
    animation(Infinity, never),
  ] };
  const settle = new (Object.getPrototypeOf(async () => {}).constructor)('document', script);
  let late;
  const waited = new Promise(done => { late = setTimeout(done, 1000, 'waited for the return to now'); });
  assert.equal(await Promise.race([settle(document), waited]), true);
  clearTimeout(late);
  assert.ok(drawn, 'a drawing animation is still waited for');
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
