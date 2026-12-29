// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../fixture.mjs';
import { providerCatalogue } from '../../../cockpit/.tmp/compiled/generated/providers.js';
import { countedDay, projectUsage } from '../../../cockpit/.tmp/compiled/src/display/usage.js';
import { projectWhere } from '../../../cockpit/.tmp/compiled/src/display/where.js';
import { renderUsage } from '../../../cockpit/.tmp/compiled/src/skins/te/usage.js';
import { renderWhere } from '../../../cockpit/.tmp/compiled/src/skins/te/where.js';

function sample() {
  const data = capture();
  const { history, calculatedOn } = data;
  history.coverage = 'local-history';
  history.usage.measure = 'total-tokens';
  const window = history.usage.today;
  const [scope] = window.subscriptionProjects;
  const [unbound] = window.bindings;
  const id = scope.subscriptionRef;
  const member = { id, row: data.projection.rows[0], account: data.subscriptions[0].accounts[0].account };
  unbound.source = member.row.id;
  const owned = { ...unbound, state: 'bound', subscriptionRef: id, sessions: 3,
    tokens: { ...unbound.tokens, total: 200, output: 50 }, pricedTokens: 100, costUsd: 0.12 };
  window.bindings.push(owned, { ...owned, subscriptionRef: 'aaaaaaaaaaaaaaaa' });
  scope.sessionCount = owned.sessions;
  history.subscriptions[0].usage.today = { state: 'measured', unit: 'total', tokens: owned.tokens.total };
  history.cost.basis = 'api-list-price';
  history.cost.currency = 'USD';
  const day = countedDay(calculatedOn);
  return { data, member, day, window };
}

const blank = () => '';

test('Usage separates visible, hidden and unbound history and carries the pre-cap counts into the page', () => {
  const { data, member, day } = sample();
  const project = selected => projectUsage(data, [member], [member], selected, [], day, day, 'today', 'en');
  const own = project(member);
  assert.deepEqual(own.total, { tokens: 200, priced: 100, usd: 0.12 });
  assert.equal(own.coverage.unpriced, 100);
  assert.equal(own.coverage.omittedModels, 1);
  assert.equal(own.coverage.partial, true);
  assert.equal(own.coverage.pricingPublicationId, data.history.usage.pricingPublicationId);
  assert.equal(own.unbound.tokens, 300);
  assert.equal(project(undefined).total.tokens, 500);
  const rendered = renderUsage(own, blank, blank, blank);
  assert.ok(rendered.lower.includes(own.conclusion));
  assert.match(rendered.lower, /300 tokens · not in total/);
});

test('Where gives the bilingual lower bound for capped unassigned sessions on older history', () => {
  const { data, member, day, window } = sample();
  const source = providerCatalogue.providers.find(provider =>
    provider.consentScopes.includes('zai.local_history')).historySources[0];
  data.history.subscriptions[0].sources = [{ source }];
  data.history.cost.models.today = [{ source, pricedTokens: 0, unpricedTokens: 16 }];
  delete window.bindings;
  window.subscriptionProjects = [];
  window.otherSessions.count = 1;
  window.sessions = [{ source, subscriptionRef: null, tokens: { total: 8 } }];
  const notice = locale => projectWhere(data, [member], [member], undefined, 'today',
    { locale, showProjectNames: false }, day, day).sessionNotice;
  assert.equal(notice('en'), 'At least 1 session without an account');
  window.sessions.push({ ...window.sessions[0] });
  assert.equal(notice('en'), 'At least 2 sessions without an account');
  assert.equal(notice('zh-CN'), '没对上账号 · 至少 2 个会话');
});

test('Where retains omitted counts and strips hidden project titles before rendering', () => {
  const { data, member, day, window } = sample();
  const project = now => projectWhere(data, [member], [member], member, 'today',
    { locale: 'en', showProjectNames: false }, now, day);
  window.sessions[0].title = 'PRIVATE TITLE';
  const where = project(day);
  assert.equal(where.sessionCount, 3);
  assert.equal(where.omittedSessions, 2);
  assert.equal(where.unlistedProjects, 1);
  assert.equal(where.coverage, 'partial');
  assert.equal(where.unconfirmedCount, 1);
  const rendered = renderWhere(where, blank);
  assert.ok(rendered.top.includes(where.listedRows[0].sessionRef));
  assert.doesNotMatch(rendered.top, /PRIVATE TITLE/);
  assert.equal(project(day + 36 * 3_600_000).coverage, 'unavailable');
});
