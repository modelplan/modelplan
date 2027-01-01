// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../fixture.mjs';
import { providerCatalogue } from '../../../cockpit/.tmp/compiled/generated/providers.js';
import { countedDay, projectUsage } from '../../../cockpit/.tmp/compiled/src/display/usage.js';
import { projectWhere } from '../../../cockpit/.tmp/compiled/src/display/where.js';
import { renderUsage } from '../../../cockpit/.tmp/compiled/src/skins/te/usage.js';
import { renderWhere } from '../../../cockpit/.tmp/compiled/src/skins/te/where.js';
import { deckModel } from '../../../cockpit/.tmp/compiled/src/deck-model.js';
import { createUsagePage } from '../../../cockpit/.tmp/compiled/src/skins/te/pages/usage.js';
import { createWherePage } from '../../../cockpit/.tmp/compiled/src/skins/te/pages/where.js';
import { observe } from '../../../cockpit/.tmp/compiled/src/skins/te/page.js';
import { escapeHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/label.js';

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

test('Usage All uses the same clock and elapsed text as Quota for stale and failed readings', () => {
  const { data, member, day } = sample();
  const now = new Date(day).setHours(12, 0, 0, 0);
  const appearance = { locale: 'en', showProjectNames: false };
  const c = { appearance, screenPage: 1, detected: [], local: name => name.en,
    shortTime: () => 'clock-07:15', since: minutes => 'elapsed-' + minutes };
  for (const [minutes, failed] of [[23, false], [285, false], [15, true]]) {
    const row = { ...member, stale: true, failed, observed: now - minutes * 60_000 };
    const v = { model: deckModel(data, now), now, range: 'today', rows: [row], visible: [row], models: [], appearance };
    const expected = observe(c, row, now, true);
    const { top } = createUsagePage().render(c, v);
    assert.ok(top.includes(escapeHTML(expected)), expected);
  }
});

test('Usage All names an unassigned record by source ID beside a tool-wide count of the same source', () => {
  const { data, member, day } = sample();
  const source = member.row.id;
  data.history.localCounts = [{ source, subscriptionRef: null, availability: 'ok',
    today: { measure: 'reader-total', tokens: 850, models: [] } }];
  const view = projectUsage(data, [member], [member], undefined, [], day, day, 'today', 'en');
  assert.equal(view.entries.find(entry => entry.kind === 'local').name, member.row.name.en);
  assert.equal(view.unboundRows[0].name, source);
});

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
  const rendered = renderUsage(own, blank, blank);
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

test('Where names a hidden No project row separately from the other project count in both languages', () => {
  const { data, member, day, window } = sample();
  const [scope] = window.subscriptionProjects;
  scope.otherProjects = 0;
  scope.sessionCount = 6;
  scope.projects = ['A', 'B', 'C', 'D', 'E', null].map((label, index) => ({
    kind: label ? 'repo' : 'none', label, sessions: 1, tokens: 6 - index,
  }));
  const page = locale => projectWhere(data, [member], [member], member, 'today',
    { locale, showProjectNames: true }, day, day);
  for (const [locale, heading, label] of [
    ['en', '5 projects', '1 other project · No project'],
    ['zh-CN', '5 个项目', '其余 1 个项目 · 没有项目'],
  ]) {
    const where = page(locale);
    assert.ok(where.conclusion.includes(heading));
    assert.deepEqual(where.shownProjects.map(project => project.name), ['A', 'B', 'C', 'D']);
    assert.equal(where.remainder.count, 1);
    assert.deepEqual(where.remainder.totals, { sessions: 2, tokens: 3 });
    assert.ok(renderWhere(where, blank).lower.includes(label));
  }

  // The engine can report additional projects beyond the ranked rows.
  scope.otherProjects = 1;
  const capped = page('en');
  assert.equal(capped.projectTotal, 6);
  assert.equal(capped.remainder.label, '2 other projects · No project');
  assert.equal(capped.remainder.totals, undefined);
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
  assert.equal(where.remainder.totals, undefined);
  assert.equal(where.coverage, 'partial');
  assert.equal(where.unconfirmedCount, 1);
  const rendered = renderWhere(where, blank);
  assert.ok(rendered.top.includes(where.listedRows[0].sessionRef));
  assert.doesNotMatch(rendered.top, /PRIVATE TITLE/);
  assert.equal(project(day + 36 * 3_600_000).coverage, 'unavailable');
});

test('Both pages draw the projected permission offer even when the skin has no pending detection', () => {
  const { data, member, day } = sample();
  const model = deckModel(data, day);
  const v = { model, now: day, range: 'today', rows: [member], visible: [member], selected: member,
    models: [], appearance: { locale: 'en', showProjectNames: false } };
  const detected = [{ id: member.row.id, historyConsentPending: true }];
  for (const [page, screenPage] of [[createUsagePage(), 1], [createWherePage(), 2]]) {
    const project = model[page.id];
    const projected = project(v, detected);
    assert.equal(projected.offerHistory, true);
    assert.equal(project({ ...v, selected: undefined }, detected).offerHistory, false);
    const drawn = page.render({ screenPage, detected: [], local: name => name.en },
      { ...v, model: { ...model, [page.id]: () => projected } });
    assert.equal(drawn.top, '');
    assert.equal(drawn.offersHistory, true);
    assert.match(drawn.lower, /data-act="history-consent"/);
  }
});

test('A reader switched off gives both selected pages an unavailable notice without a zero total', () => {
  const { data, member, day } = sample();
  data.history = { coverage: 'unavailable', subscriptions: [],
    providerHistory: [{ tool: member.row.id, availability: 'off' }] };
  const model = deckModel(data, day);
  const v = { now: day, range: 'today', rows: [member], visible: [member], selected: member,
    models: [], appearance: { locale: 'en', showProjectNames: false } };
  const usage = model.usage(v, []);
  const where = model.where(v, []);
  assert.equal(usage.hasTotals, false);
  assert.equal(usage.lower, 'message');
  assert.equal(where.coverage, 'unavailable');
  assert.equal(where.emptyProjects, usage.emptyChart);
  assert.ok(renderUsage(usage, blank, blank).lower.includes(usage.emptyChart));
  assert.ok(renderWhere(where, blank).lower.includes(usage.emptyChart));
  assert.doesNotMatch(usage.conclusion + where.conclusion, /0 tokens|0 sessions/);
});

test('A stale reading keeps its figures but loses current markers, then midnight clears Today', () => {
  const { data, member, day, window } = sample();
  data.history.usage.recent7d = window;
  const midnight = new Date(day);
  midnight.setHours(24, 0, 0, 0);
  const now = midnight.getTime() - 1;
  const stale = { ...member, stale: true, observed: now - 120_000 };
  const model = deckModel(data, now);
  const v = { now, range: 'today', rows: [stale], visible: [stale], models: [],
    appearance: { locale: 'en', showProjectNames: false } };
  const usage = model.usage(v, []);
  const where = model.where(v, []);
  assert.equal(usage.entries[0].value.tokens, 200);
  assert.equal(usage.entries[0].current, false);
  assert.equal(where.listedRows[0].current, false);
  assert.doesNotMatch(renderUsage(usage, blank, blank).top, /data-reading-value="200"/);
  assert.doesNotMatch(renderWhere(where, blank).top, /data-reading-value=/);
  assert.equal(model.nextDeadline([], 'today'), midnight.getTime());
  const next = model.at(midnight.getTime());
  const after = { ...v, now: next.now };
  assert.equal(next.usage(after, []).hasTotals, false);
  assert.equal(next.where(after, []).coverage, 'unavailable');
  assert.equal(next.where(after, []).listedRows.length, 0);
  const kept = { ...after, range: '7d' };
  assert.equal(next.usage(kept, []).showDate, true);
  assert.equal(next.where(kept, []).showsDate, true);
});

for (const [page, screenPage] of [[createUsagePage(), 1], [createWherePage(), 2]]) {
  for (const locale of ['en', 'zh-CN']) {
    const short = locale === 'en' ? 'As of Dec 15' : '截至 12月15日';
    const full = locale === 'en' ? 'As of Dec 15, 2026' : '截至 2026年12月15日';
    const role = `data-role="te-${page.id}-retained"`;
    for (const range of ['7d', '30d']) {
      test(`#4646 ${page.id} ${locale} ${range} keeps the retained date beside the figures during a key comparison`, () => {
        const { data, member, day, window } = sample();
        data.history.usage.recent7d = data.history.usage.recent30d = window;
        const appearance = { locale, showProjectNames: true };
        const c = { appearance, screenPage, detected: [] };
        const model = deckModel(data, day);
        const midnight = new Date(day).setHours(24, 0, 0, 0);
        const render = (now, keyComparison) => page.render({ ...c, keyComparison }, {
          model: model.at(now), now, range, appearance, rows: [member], visible: [member], selected: member, models: [],
        });
        const current = render(day, true);
        assert.doesNotMatch(current.labels + current.top + current.lower, /As of |截至 |te-(usage|where)-retained/);
        const kept = render(midnight, true);
        assert.match(kept.top, /data-role="reading-number"/);
        const tag = page.id === 'where' ? 'small' : 'span';
        assert.ok(kept.labels.includes(`<${tag} ${role} title="${full}">${short}</${tag}>`));
        assert.equal((kept.labels + kept.top + kept.lower).split(`>${short}<`).length - 1, 1);
        const closed = render(midnight, false);
        assert.ok(closed.lower.includes(role) && !closed.labels.includes(role));
      });
    }
  }
}

test('Usage and Where project full and short labels, amounts, dates and hover text in both languages', () => {
  for (const locale of ['en', 'zh-CN']) {
    const en = locale === 'en';
    const { data, member, day, window } = sample();
    member.account = { ...member.account, plan: { name: { en: 'Pro', zh: '专业' } } };
    window.sessions[0].lastObservedAt = new Date(day - 60000).toISOString();
    const v = { now: day, range: 'today', rows: [member], visible: [member], selected: member, models: [],
      appearance: { locale, showProjectNames: true } };
    const model = deckModel(data, day);
    const usage = model.usage(v, []), where = model.where(v, []);
    assert.equal(usage.plan, en ? 'Pro' : '专业');
    assert.equal(where.plan, usage.plan);
    assert.equal(usage.estimate, en ? '≈$0.12 est.' : '≈$0.12 估算');
    assert.equal(usage.entries[0].shareLabel, en ? 'Share 1%' : '占 1%');
    assert.equal(usage.unboundAmount, en ? 'Records without an account · 300 tokens' : '没对上账号的记录 · 300 token');
    assert.equal(usage.unboundKey, en ? 'Records without an account · 300 tokens · not in total' : '没对上账号的记录 · 300 token · 未计入合计');
    assert.equal(usage.unboundNotice, en ? 'Records without an account · Excluded from this account: 1 session could not be verified.'
      : '没对上账号的记录 · 未计入此账号：有 1 个会话无法确认归属。');
    assert.equal(usage.chartSlots[0].description, en ? '00:00 · No recorded usage' : '00:00 · 没有用量记录');
    assert.equal(usage.chartSlots[0].unconfirmedTitle, en ? '00:00 · Records without an account · 0 tokens' : '00:00 · 没对上账号的记录 · 0 token');
    assert.equal(where.shownProjects[0].sessionLabel, en ? '1 session' : '1 个会话');
    assert.equal(where.listedRows[0].last, en ? '1m ago' : '1 分钟前');
    const retained = { ...v, now: day + 86400000, range: '7d' };
    const date = { short: en ? 'As of Dec 15' : '截至 12月15日', full: en ? 'As of Dec 15, 2026' : '截至 2026年12月15日' };
    assert.deepEqual(model.usage(retained, []).date, date);
    assert.deepEqual(model.where(retained, []).date, date);
    assert.equal(usage.date, undefined);
    assert.equal(where.date, undefined);
    assert.ok(renderUsage(usage, blank, blank).labels.includes(usage.plan));
    assert.ok(renderWhere(where, blank).labels.includes(where.plan));
  }
});
