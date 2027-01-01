// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { projectUsage } from '../../../cockpit/.tmp/compiled/src/display/usage.js';

const now = new Date(2026, 11, 20, 12).getTime();
const row = id => ({ id, account: { subscriptionRef: id, plan: {} }, row: { id, name: { en: id, zh: id } } });
const rows = [row('codex'), row('claude')];
function scene() {
  const subscriptions = rows.map(({ id }) => ({ subscriptionRef: id, sources: [{ source: id }] }));
  const history = { coverage: 'local-history', subscriptions, hourly: [], providerHistory: [],
    daily: [{ source: 'codex', at: '2026-12-10', observedOutputTokens: 20 }] };
  const view = (selected, locale = 'en', time = now) => projectUsage({ history, subscriptions }, rows, rows, selected,
    [], time, now, 'today', locale, [], () => '');
  return { history, view };
}

test('#4258 permission precedes counts-only tools, then records outside the chosen period', () => {
  const { history, view } = scene();
  assert.equal(view(rows[0]).lowerReason, 'No records in this period');
  assert.equal(view(rows[1]).lowerReason, '');
  assert.equal(view(rows[0], 'en', now + 86400000).lowerReason, '');
  history.localCounts = rows.map(({ id }) => ({ subscriptionRef: id, source: id, availability: 'ok',
    today: { tokens: 100, measure: 'reader-total', models: [] } }));
  assert.equal(view().lowerReason, "These tools don't report daily usage");
  assert.equal(view(rows[1]).lowerReason, "This tool doesn't report daily usage");
  history.providerHistory = [{ tool: 'claude', availability: 'consent_required' }];
  assert.equal(view().lowerReason, 'Needs your permission');
  assert.equal(view(rows[1]).permissionTitle, "ModelPlan needs your permission to read this tool's local history.");
  assert.equal(view(rows[1], 'zh-CN').permissionTitle, '');
});

test('#4258 an unreadable source is not evidence of an empty period', () => {
  const { history, view } = scene();
  history.providerHistory = [{ tool: 'codex', availability: 'partial' }];
  assert.equal(view(rows[0]).lowerReason, '');
  assert.equal(view().lowerReason, '');
});

test('#4258 use binding price coverage even when the engine supplies no daily cost table', () => {
  const { history, view } = scene();
  const bound = { source: 'codex', subscriptionRef: 'codex', sessions: 1, pricedTokens: 0,
    tokens: { total: 60, complete: true, output: 30 } };
  history.usage = { today: { bindings: [bound], tokens: bound.tokens, costState: 'unpriced' } };
  assert.equal(view(rows[0]).priceNote, 'No published price');
  assert.equal(view().priceNote, 'No published price');
  bound.pricedTokens = 10;
  history.usage.today.costState = 'partial';
  assert.equal(view(rows[0]).priceNote, '');
  assert.equal(view().priceNote, '');
});

test('#4258 a measured summary without price coverage is not evidence of an unpublished price', () => {
  const { history, view } = scene();
  history.subscriptions[0].usage = { today: { state: 'measured', tokens: 500, unit: 'total' } };
  history.cost = { basis: 'api-list-price', currency: 'USD', daily: [], hourly: [], models: { today: [] } };
  assert.equal(view().priceNote, '');
  assert.equal(view(rows[0]).priceNote, '');
  history.cost.daily.push({ source: 'codex', at: '2026-12-20', pricedTokens: 0, unpricedTokens: 500, estimatedUsd: 0 });
  assert.equal(view().priceNote, 'No published price');
  assert.equal(view(rows[0]).priceNote, 'No published price');
});
