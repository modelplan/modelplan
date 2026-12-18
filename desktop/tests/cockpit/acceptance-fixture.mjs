// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { sampleWithDetails, shell } from './fixture.mjs';

export const seed = JSON.parse(readFileSync(new URL(
  '../../native/verification/walkthrough/seed-acceptance.json', import.meta.url)));
export const NOW = seed.clock;
const minute = 60_000;
const at = offset => new Date(Date.parse(NOW) + offset * minute).toISOString();
const dateHour = (day, hour) => at(day * 1440 + (hour - 12) * 60);
const names = (en, zh = en) => ({ en, zh });
const tokenCounts = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
const scopes = { today: 0, recent7d: -6, recent30d: -29 };
const blankRank = { entities: 0, top: [], totalObservedOutputTokens: 0 };
const rank = { attribution: 'source', measure: 'observed-output-tokens', recent7d: blankRank, recent30d: blankRank };
const blankSpeed = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null,
  eligibleRequests: 0, observedRequests: 0, generationTps: null, cacheHitRatio: null };

function aggregate(rows, keyOf) {
  const totals = new Map();
  for (const row of rows) {
    const key = JSON.stringify(keyOf(row));
    const sum = totals.get(key) ?? { ...keyOf(row), pricedTokens: 0, unpricedTokens: 0, estimatedUsd: 0 };
    sum.pricedTokens += row.priced;
    sum.unpricedTokens += row.unpriced ?? 0;
    sum.estimatedUsd = sum.pricedTokens / 1_000_000;
    totals.set(key, sum);
  }
  return [...totals.values()];
}

function history(accounts, where) {
  const rows = (where ? where.sessionTokens.map((priced, account) => ({
    day: 0, hour: 11, account, model: 'model-a', priced,
  })) : seed.usageLedger).filter(row => accounts[row.account]).map((row, index) => ({
    ...row, source: accounts[row.account].source, subscriptionRef: accounts[row.account].ref,
    sessionRef: (100 + index).toString(16).padStart(16, '0'),
    at: dateHour(row.day, row.hour), total: row.priced + (row.unpriced ?? 0),
  }));
  const models = {}, usage = {};
  const bindings = accounts.map(({ ref, source }) => ({
    subscriptionRef: ref, sources: [{ source, bindingBasis: 'source-wide-current-binding',
      recent7d: blankSpeed, recent30d: blankSpeed }], usage: {},
  }));
  for (const [scope, first] of Object.entries(scopes)) {
    const entries = rows.filter(row => row.day >= first);
    const total = entries.reduce((sum, entry) => sum + entry.total, 0);
    models[scope] = aggregate(entries, ({ model, source }) => ({ model, source }));
    for (const binding of bindings) {
      const own = entries.filter(row => row.subscriptionRef === binding.subscriptionRef);
      binding.usage[scope] = { state: 'measured', unit: 'total',
        tokens: own.reduce((sum, row) => sum + row.total, 0),
        estimatedUsd: own.reduce((sum, row) => sum + row.priced, 0) / 1_000_000 };
    }
    const sessions = entries.map(entry => ({
      title: entry.source + ' work', sessionRef: entry.sessionRef,
      source: entry.source, subscriptionRef: entry.subscriptionRef, projectRef: 'p1', projectKind: 'repo',
      projectState: 'named', projectLabel: 'Workshop', model: entry.model, effort: 'high', modelApprox: false,
      costUsd: entry.priced / 1_000_000, costState: entry.unpriced ? 'partial' : 'priced',
      firstObservedAt: where ? at(-where.firstObservedMinutesAgo) : entry.at,
      lastObservedAt: where ? at(-where.lastObservedMinutesAgo) : entry.at,
      tokens: tokenCounts(entry.total), share: entry.total / total, running: Boolean(where && entry.account === 1),
    }));
    const projects = sessions.length ? [{
      ref: 'p1', label: 'Workshop', kind: 'repo', tokens: tokenCounts(total), share: 1, sessions: sessions.length,
      running: sessions.some(session => session.running), firstObservedAt: sessions[0].firstObservedAt,
      lastObservedAt: sessions.at(-1).lastObservedAt, model: 'model-a', modelApprox: false, effort: 'high',
      costUsd: sessions.reduce((sum, session) => sum + session.costUsd, 0),
      costState: entries.some(entry => entry.unpriced) ? 'partial' : 'priced',
      sources: [...new Set(entries.map(row => row.source))],
      subscriptionRefs: [...new Set(entries.map(row => row.subscriptionRef))],
    }] : [];
    const other = { tokens: tokenCounts(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
    usage[scope] = { tokens: tokenCounts(total), costUsd: entries.reduce((sum, row) => sum + row.priced, 0) / 1_000_000,
      costState: entries.some(entry => entry.unpriced) ? 'partial' : 'priced',
      projectCount: projects.length, sessionCount: sessions.length, projects, sessions,
      otherProjects: other, otherSessions: other, backgroundReview: null };
  }
  return { version: 1, coverage: 'local-history', dailyFrom: dateHour(-29, 0).slice(0, 10), recordingSince: null,
    cycles: [], daily: [], hourly: [], sources: [...new Set(rows.map(row => row.source))], tools: rank, models: rank,
    projects: { recent7d: [], recent30d: [] }, subscriptions: bindings, usage: { measure: 'total-tokens', ...usage },
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, models,
      hourly: aggregate(rows.filter(row => row.day === 0), ({ at, source }) => ({ at, source })),
      daily: aggregate(rows, ({ at, source }) => ({ at: at.slice(0, 10), source })) } };
}

function resolveTime(value) {
  const [, direction, amount, unit] = /^@now([+-])(\d+)([md])$/.exec(value);
  return at((direction === '-' ? -1 : 1) * Number(amount) * (unit === 'd' ? 1440 : 1));
}

function resetTime(value) {
  return value == null ? null : at(value);
}

export function acceptanceFixture(id = 'normal') {
  const scenario = seed.cases[id];
  if (!scenario) throw new Error('Unknown acceptance scenario: ' + id);
  const data = sampleWithDetails();
  const template = data.projection.rows[0];
  const templateAccount = template.accounts[0];
  const accounts = seed.accounts.slice(0, scenario.accountCount);
  const freshUntil = at(seed.windows.five.resetMinutes);
  data.projection.rows = accounts.map((account, index) => {
    const { name, source, ref, remaining, payAsYouGo, working } = account;
    const five = { ...seed.windows.five, remaining: index === 0 ? scenario.remaining ?? remaining : remaining };
    if (index === 0 && 'resetMinutes' in scenario) five.resetMinutes = scenario.resetMinutes;
    if (payAsYouGo && 'geminiRemaining' in scenario) five.remaining = scenario.geminiRemaining;
    const week = { ...seed.windows.week, remaining: index === 0 ? scenario.weeklyRemaining ?? remaining : remaining };
    const observedAt = at(-(index === 0 ? scenario.observedMinutesAgo ?? seed.quotaObservedMinutesAgo : seed.quotaObservedMinutesAgo));
    const window = (id, role, label, spec, poolKey = 'main') => ({
      source: templateAccount.windows[0].source, id, role, label, durationSeconds: spec.minutes * 60,
      limitKey: poolKey, poolKey, resetMode: 'fixed', remainingPercent: spec.remaining,
      resetsAt: resetTime(spec.resetMinutes), observedAt, current: true, validUntil: freshUntil,
    });
    const windows = [window('five', 'session', names('5 hours', '5时'), five)];
    const overageAllowed = payAsYouGo || (index === 0 && scenario.overageAllowed);
    if (overageAllowed) windows[0].full = five.remaining === 0;
    if (!payAsYouGo) windows.push(window('week', 'weekly', names('Week', '周'), week));
    if (index === 0) windows.push(window('extra', 'other', names('Extra model', '专项型号'), seed.windows.extra, 'models'));
    const failure = index === 1 ? scenario.failure : undefined;
    const row = { ...template, id: source, vendorKey: source, name: names(name), order: index + 1, expiresAt: null,
      refreshNotBefore: undefined, state: scenario.pending ? 'needs_consent' : failure ? 'failed' : 'fresh',
      consent: scenario.pending ? 'unset' : 'allowed' };
    row.accounts = scenario.pending ? [] : [{
      kind: 'subscription', subscriptionRef: ref, accountLocator: null, route: templateAccount.route,
      sourceDetail: templateAccount.sourceDetail, beta: false, credits: null,
      plan: { id: source, name: names('Synthetic plan', '模拟方案') },
      valueState: failure ? 'retained' : 'current', observedAt, freshUntil, windows,
      lastFailure: failure ? { code: failure, at: at(-2) } : null,
      activity: working ? [{ sessionRef: (index + 1).toString(16).padStart(16, '0'), subscriptionRef: ref,
        bindingVerified: true, phase: 'model', recordAt: at(-seed.activityMinutesAgo),
        expiresAt: at(seed.activityMinutes - seed.activityMinutesAgo) }] : [],
    }];
    return row;
  });
  data.subscriptions = data.projection.rows.flatMap(row => row.accounts.map(account => ({
    subscriptionRef: account.subscriptionRef, accounts: [{ tool: row.id, account }],
  })));
  // Replace unread records from the capture, whose subscription and window IDs belong to its own readings.
  data.projection.unread = { records: [] };
  const [codex] = data.projection.rows;
  if (scenario.runsOutMinutes) {
    data.details.forecasts = [{ source: codex.id, subscriptionRef: codex.accounts[0].subscriptionRef, windowId: 'five',
      runsOutAt: at(scenario.runsOutMinutes), pace: 'tight', basis: 'recent-rate', observedAt: codex.accounts[0].observedAt }];
  }
  if (scenario.resetCredits) {
    const { count, expiresMinutes } = scenario.resetCredits;
    const expiresAt = at(expiresMinutes);
    codex.accounts[0].resetCards = { state: 'complete', count, earliestExpiresAt: expiresAt, truncated: false,
      sources: [{ source: 'codex-account', observedAt: codex.accounts[0].observedAt }],
      items: Array.from({ length: count }, (_, index) => ({ id: (index + 1).toString(16).padStart(64, '0'), expiresAt })) };
  }
  if (scenario.notice) {
    const { id, rowId, provider, source, status, kind, version, publishedAt, expiresAt, schedule } = seed.notice;
    data.details.resetEvents = [{ id, rowId, provider, source, status, kind, version,
      publishedAt: resolveTime(publishedAt), expiresAt: resolveTime(expiresAt),
      schedule: { ...schedule, from: resolveTime(schedule.from), through: resolveTime(schedule.through) } }];
    codex.accounts[0].windows = codex.accounts[0].windows.filter(window => window.id === 'week');
  }
  if (id === 'alerts') {
    const [account] = codex.accounts;
    const weekly = account.windows.find(window => window.id === 'week');
    const expiresAt = Date.parse(weekly.resetsAt) < Date.parse(weekly.validUntil) ? weekly.resetsAt : weekly.validUntil;
    data.projection.unread.records.push({ id: '1'.repeat(32), source: codex.id, subscriptionRef: account.subscriptionRef,
      windowId: weekly.id, severity: 'critical', expiresAt });
  }
  if (!scenario.pending) {
    data.history = history(accounts, scenario.where ? seed.where : null);
    data.details.recentSessions = data.history.usage.today.sessions.map(session => ({
      sessionRef: session.sessionRef, subscriptionRef: session.subscriptionRef, source: session.source,
      model: session.model, effort: session.effort, projectLabel: session.projectLabel,
      lastObservedAt: session.lastObservedAt, totalTokens: session.tokens.total,
    }));
  }
  if (scenario.readersOff) {
    const text = names('Readers are off', '读取已关闭');
    data.projection.rowsSummary = { state: 'readers_off', text, reason: { code: 'readers_off', text }, nextStep: null };
  }
  return { data, load: { ...('hiddenIndex' in scenario && { hiddenMembers: [accounts[scenario.hiddenIndex].ref] }),
    shell: { ...shell, range: 'today', refreshing: scenario.refreshing ?? false },
    ...('redBelow' in scenario && { redBelow: scenario.redBelow }) } };
}
