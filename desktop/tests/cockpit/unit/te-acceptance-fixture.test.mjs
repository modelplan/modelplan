// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { acceptanceFixture, NOW } from '../acceptance-fixture.mjs';
import { assertChartOrder } from '../chart-order.mjs';
import { SCENARIOS } from '../fidelity/scenarios.mjs';
import { edgeClock, teEdgeFixture } from '../te-edge-fixture.mjs';
import { mutators, scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';

const account = (fixture, index = 0) => acceptanceFixture(fixture).data.projection.rows[index].accounts[0];
const tokens = rows => rows.reduce((sum, row) => sum + row.pricedTokens + row.unpricedTokens, 0);

test('F-01: all representations of a calendar range count the same tokens and dollars', () => {
  const { history } = acceptanceFixture().data;
  const today = history.cost.daily.filter(row => row.at === '2026-11-04');
  assert.equal(tokens(history.cost.hourly), 16_500_000);
  assert.equal(tokens(today), 16_500_000);
  const reference = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url)));
  for (const [scope, { tokens: total, usd }] of Object.entries(reference.teAcceptance)) {
    assert.equal(tokens(history.cost.models[scope]), total);
    assert.equal(history.usage[scope].tokens.total, total);
    assert.equal(history.usage[scope].sessions.reduce((sum, row) => sum + row.tokens.total, 0), total);
    assert.equal(history.subscriptions.reduce((sum, row) => sum + row.usage[scope].tokens, 0), total);
    assert.ok(Math.abs(history.usage[scope].costUsd - usd) < 1e-9);
  }
  assert.equal(history.cost.hourly.find(row => row.at.includes('T02:')).estimatedUsd, 0.6);
  const weeklySessions = new Map(history.usage.recent7d.sessions.map(session => [session.sessionRef, session]));
  for (const session of history.usage.today.sessions) {
    assert.deepEqual(weeklySessions.get(session.sessionRef), {
      ...session, share: session.tokens.total / history.usage.recent7d.tokens.total,
    });
  }
  assertChartOrder(today.map(row => ({ id: row.source, pos: today.indexOf(row) })),
    ['codex', 'claude', 'cursor', 'gemini'], 'synthetic day source order');
});

test('F-02: Where derives shares of 40, 30, 20 and 10 percent from the 20K project', () => {
  const { today } = acceptanceFixture('where').data.history.usage;
  assert.deepEqual(today.sessions.map(row => row.share), [0.4, 0.3, 0.2, 0.1]);
  assert.deepEqual(today.sessions.map(row => row.tokens.total), [8000, 6000, 4000, 2000]);
  assert.equal(today.projects[0].tokens.total, 20000);
  assert.equal(Date.parse(today.projects[0].lastObservedAt) - Date.parse(today.projects[0].firstObservedAt), 114 * 60_000);
});

test('F-03: an independent weekly refill and reading freshness', () => {
  const [five, week] = account('normal').windows;
  assert.equal(five.resetsAt, '2026-11-04T13:00:00.000Z');
  assert.equal(week.resetsAt, '2026-11-08T12:00:00.000Z');
  assert.equal(week.validUntil, five.validUntil);
  assert.notEqual(week.resetsAt, week.validUntil);
});

test('F-04 and supplemental bindings fault: labels and history belong to the same sources and refs', () => {
  const { projection, subscriptions, history } = acceptanceFixture().data;
  const refs = projection.rows.map(row => row.accounts[0].subscriptionRef);
  assert.deepEqual(projection.rows.map(row => row.name.en), ['Codex', 'Claude Code', 'Cursor', 'Gemini CLI']);
  assert.equal(new Set(refs).size, 4);
  assert.deepEqual(subscriptions.map(row => row.subscriptionRef), refs);
  assert.deepEqual(history.subscriptions.map(row => [row.subscriptionRef, row.sources[0].source]),
    projection.rows.map(row => [row.accounts[0].subscriptionRef, row.id]));
});

test('F-05: normal and unreadable cases carry history and calendar days', () => {
  for (const id of ['normal', 'read-failed']) {
    const { history } = acceptanceFixture(id).data;
    assert.equal(history.dailyFrom, '2026-10-06');
    assert.deepEqual([...new Set(history.cost.daily.map(row => row.at))],
      ['2026-10-30', '2026-11-01', '2026-11-03', '2026-11-04']);
    assert.ok(history.usage.today.sessions.length > 0);
  }
});

test('F-06: the forecast names the correct bound window and precedes its known reset', () => {
  const { data } = acceptanceFixture('warning');
  const [forecast] = data.details.forecasts;
  const reading = account('warning');
  assert.equal(forecast.subscriptionRef, reading.subscriptionRef);
  assert.equal(forecast.windowId, reading.windows[0].id);
  assert.equal(reading.windows[0].remainingPercent, 12);
  assert.equal(Date.parse(forecast.runsOutAt) - Date.parse(NOW), 30 * 60_000);
  assert.equal(Date.parse(reading.windows[0].resetsAt) - Date.parse(forecast.runsOutAt), 30 * 60_000);
  assert.equal(account('unknown-reset').windows[0].resetsAt, null);
});

test('supplemental faults: distinct used-up and gap cases, third page, scoped reset and exact activity lifetime', () => {
  assert.equal(account('exhausted').windows[0].resetsAt, '2026-11-04T13:00:00.000Z');
  assert.equal(account('gap').windows[0].resetsAt, '2026-11-04T15:00:00.000Z');
  assert.equal(account('refilled').windows[0].remainingPercent, 100);
  assert.equal(account('gap', 3).windows[0].full, false);
  assert.equal(account('normal', 3).windows[0].full, true);
  assert.equal(account('pay-as-you-go').windows[0].full, true);
  const { subscriptions } = acceptanceFixture('nine').data;
  assert.equal(new Set(subscriptions.map(row => row.subscriptionRef)).size, 9);
  const [, , extra] = account('normal').windows;
  assert.equal(extra.durationSeconds, 86_400);
  assert.equal(extra.poolKey, 'models');
  assert.equal(extra.remainingPercent, 0);
  const cards = account('extra-reset').resetCards;
  assert.equal(cards.count, 1);
  assert.equal(cards.items[0].expiresAt, '2026-11-05T12:00:00.000Z');
  const [activity] = account('normal', 1).activity;
  assert.equal(Date.parse(activity.expiresAt) - Date.parse(activity.recordAt), 600_000);
});

test('other answer-sheet inputs keep separate readers-off, no subscription, hidden and unread states', () => {
  assert.equal(acceptanceFixture('empty').data.subscriptions.length, 0);
  assert.equal(acceptanceFixture('readers-off').data.projection.rowsSummary.state, 'readers_off');
  assert.deepEqual(acceptanceFixture('hidden').load.hiddenMembers, [account('normal').subscriptionRef]);
  assert.equal(account('alerts').windows[0].remainingPercent, 8);
  assert.equal(acceptanceFixture('alerts').data.details.resetEvents[0].schedule.from, '2026-11-08T12:00:00.000Z');
  assert.ok(acceptanceFixture('consent').data.projection.rows.every(row => row.state === 'needs_consent'));
});

test('L-02 exercises continuous time between actual events in the seven-day range', () => {
  const drag = SCENARIOS.find(scenario => scenario.id === 'time-slider').steps.find(step => step.op === 'tapeTo');
  assert.equal(drag.at * 168, 61.4);
  const preview = Date.parse(NOW) + drag.at * 168 * 60 * 60_000;
  const snapRadius = 12 / 338 * 168 * 60 * 60_000;
  const { data } = acceptanceFixture();
  for (const row of data.projection.rows) {
    for (const window of row.accounts[0].windows) {
      assert.ok(Math.abs(Date.parse(window.resetsAt) - preview) > snapRadius);
    }
  }
});

test('the #2487 edge scenarios keep their own readings beside the shared scenarios', () => {
  const readings = data => data.projection.rows.map(row => row.accounts[0].windows.map(window => window.remainingPercent));
  assert.deepEqual(readings(scenes['edge-base']().data), [[79, 79, 0], [60, 60], [41, 41], [0]]);
  const { history } = mutators.rich(scenes['edge-base']().data);
  assert.deepEqual(history.usage.today.sessions.map(session => session.tokens.total), [8000, 6000, 4000, 2000]);
  assert.equal(history.cost.hourly.length, 5);
  for (const scenario of ['where-eight', 'where-notices', 'where-other-sessions', 'usage-unpublished', 'alerts-unread',
    'alerts-acknowledged', 'deck', 'deck-waiting', 'models-nine', 'models-unlisted']) {
    assert.ok(teEdgeFixture(scenario).history.usage.today, scenario);
  }
});

test('#3720 Usage All has two subscriptions without totals and sessions for only one', () => {
  for (const [scenario, range, hoursBack] of [
    ['usage-all-today', 'today', 1],
    ['usage-all-7d-record-inside-range', 'recent7d', 3 * 24],
    ['usage-all-30d-record-before-range', 'recent30d', 90 * 24],
  ]) {
    const { projection, subscriptions, history } = teEdgeFixture(scenario);
    assert.equal(projection.rows.length, 2);
    assert.equal(subscriptions.length, 2);
    assert.equal(history.subscriptions.length, 2);
    assert.equal(Date.parse(edgeClock) - Date.parse(history.recordingSince), hoursBack * 3600000);
    assert.equal(history.dailyFrom, history.recordingSince.slice(0, 10));
    for (const sub of history.subscriptions) assert.equal(sub.usage[range].state, 'not-reported');
    const { bindings, sessions } = history.usage[range];
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].subscriptionRef, subscriptions[0].subscriptionRef);
    assert.ok(bindings[0].tokens.total > 0);
    assert.ok(sessions.length > 0);
    assert.ok(sessions.every(session => session.subscriptionRef === bindings[0].subscriptionRef));
  }
});

test('Where captures one assigned session and three unassigned sources including the longest catalogue name', () => {
  const catalogue = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/provider-descriptors.json', import.meta.url)));
  const providers = catalogue.providers.filter(provider => provider.sessionDisplay);
  const { sessions, bindings, tokens, sessionCount } = teEdgeFixture('where-unassigned').history.usage.today;
  assert.equal(sessionCount, 4);
  assert.deepEqual(sessions.map(session => session.source), ['codex', 'claude', 'copilot', 'local-cli']);
  assert.ok(sessions[0].subscriptionRef);
  assert.ok(sessions.slice(1).every(session => session.subscriptionRef === null));
  assert.ok(sessions.some(session => session.title.length > 30));
  for (const locale of ['en', 'zh']) {
    const longest = Math.max(...providers.map(provider => provider[locale].length));
    assert.equal(providers.find(provider => provider.id === sessions[2].source)[locale].length, longest);
  }
  assert.ok(!providers.some(provider => [provider.id, ...provider.aliases].includes(sessions[3].source)));
  assert.deepEqual(bindings.map(binding => binding.state), ['bound', 'unbound', 'unbound', 'unbound']);
  assert.equal(tokens.total, sessions.reduce((sum, session) => sum + session.tokens.total, 0));
});

test('the after-remove capture scene holds nothing of the removed tool, and its totals are the parts left (#3621)', () => {
  const before = teEdgeFixture('deck');
  const data = teEdgeFixture('after-remove');
  const [kept, removed] = before.projection.rows;
  assert.deepEqual(data.projection.rows.map(row => [row.id, row.state, row.accounts.length]),
    [[kept.id, kept.state, 1], [removed.id, 'needs_consent', 0]]);
  const published = JSON.stringify([data.history, data.subscriptions, data.details]);
  assert.ok(!published.includes(`"${removed.id}"`) && !published.includes(removed.accounts[0].subscriptionRef));
  const { today, recent7d, recent30d } = data.history.usage;
  assert.ok(recent7d === today && recent30d === today);
  const sum = (list, read) => list.reduce((total, item) => total + read(item), 0);
  const total = sum(today.sessions, session => session.tokens.total);
  assert.equal(total, 12_000);
  assert.deepEqual([today.tokens.total, sum(today.projects, project => project.tokens.total)], [total, total]);
  assert.equal(today.sessionCount, today.sessions.length);
  for (const list of [data.history.cost.hourly, data.history.cost.daily, ...Object.values(data.history.cost.models)])
    assert.equal(sum(list, entry => entry.pricedTokens), total);
  for (const usage of Object.values(data.history.subscriptions[0].usage)) assert.equal(usage.tokens, total);
  assert.equal(sum(data.details.recentSessions, session => session.totalTokens), total);
});
