// SPDX-License-Identifier: MIT
// Shared synthetic design evidence for issue #2487. Keep the base rich scene intact.
import { pathToFileURL } from 'node:url';
import { scenes, mutators } from '../../cockpit/tools/te-proto-diff-scenes.mjs';
import { withQuotaDisplay } from './quota-display-fixture.mjs';

export const edgeClock = '2026-11-04T12:00:00Z';
export const unpublishedNames = ['Nova', 'Aurora Frontier Research Preview Extended 2026'];
// What the native capture needs beside the display data. Its Swift file names no provider itself.
export const deckTools = { second: 'Claude Code',
  waiting: [{ id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] }] };
const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });

export function teEdgeFixture(scenario, clock = edgeClock) {
  const data = mutators.rich(scenes.default().data);
  const now = Date.parse(clock);
  const at = minutes => new Date(now + minutes * 60_000).toISOString();
  data.calculatedOn = new Date(now).toISOString().slice(0, 10);
  const [row] = data.projection.rows;
  const ref = row.accounts[0].subscriptionRef;
  const today = data.history.usage.today;
  const seed = today.sessions[0];
  const makeSession = (index, subscriptionRef = ref) => ({ ...seed,
    title: `Session ${index + 1}`, sessionRef: (100 + index).toString(16).padStart(16, '0'),
    subscriptionRef, source: 'codex', firstObservedAt: at(-50 - index), lastObservedAt: at(index < 2 ? -1 : -20 - index),
    running: index < 2, tokens: tokens((8 - index) * 1000), share: (8 - index) / 36,
  });
  for (const tool of data.projection.rows) {
    const account = tool.accounts[0];
    account.observedAt = at(-2); account.freshUntil = at(60);
    for (const window of account.windows) {
      window.validUntil = at(60); window.resetsAt = at(120); window.observedAt = at(-2);
    }
  }
  data.subscriptions = data.projection.rows.map(tool => ({ subscriptionRef: tool.accounts[0].subscriptionRef,
    accounts: [{ tool: tool.id, account: structuredClone(tool.accounts[0]) }] }));
  data.details.recentSessions = [];
  data.details.sessions = [];
  data.projection.unread = { records: [] };
  if (['where-eight', 'where-notices', 'where-other-sessions'].includes(scenario)) {
    const notices = scenario === 'where-notices';
    const capped = scenario === 'where-other-sessions';
    today.sessions = Array.from({ length: notices || capped ? 6 : 8 }, (_, index) => makeSession(index, notices && index >= 3 ? null : ref));
    if (!notices) today.sessions.reverse(); // Input order is deliberately different from the desired running-first order.
    today.sessionCount = notices ? 6 : 8;
    today.otherSessions = { ...today.otherSessions, count: capped ? 2 : 0, tokens: tokens(capped ? 3000 : 0), share: capped ? 3 / 36 : 0 };
    today.tokens = tokens(notices ? 33_000 : 36_000);
    for (const session of today.sessions) session.share = session.tokens.total / today.tokens.total;
    today.projects = [{ ...today.projects[0], tokens: today.tokens, sessions: today.sessionCount, sources: ['codex'], subscriptionRefs: [ref],
      firstObservedAt: at(-58), lastObservedAt: at(-1) }];
    if (notices) {
      today.bindings = [
        { source: 'codex', subscriptionRef: ref, state: 'bound', sessions: 3, tokens: tokens(21_000), pricedTokens: 0, costUsd: null },
        ...['signed_out_at_read', 'two_accounts', 'before_cutoff'].map((reason, index) => ({ source: 'codex', subscriptionRef: null,
          state: 'unbound', reason, sessions: 1, tokens: tokens((5 - index) * 1000), pricedTokens: 0, costUsd: null })),
      ];
    }
  } else if (scenario === 'usage-unpublished') {
    // As the engine reports it: an unpublished model has the id "unknown" and its readable name in modelDisplay.
    const used = [{ model: 'model-a' }, ...unpublishedNames.map(modelDisplay => ({ model: 'unknown', modelDisplay }))];
    today.sessions = used.map((model, index) => ({ ...makeSession(index), ...model, tokens: tokens((3 - index) * 1000), share: (3 - index) / 6 }));
    today.sessionCount = 3;
    today.tokens = tokens(6000);
    today.projects = [{ ...today.projects[0], tokens: today.tokens, sessions: 3, sources: ['codex'], subscriptionRefs: [ref] }];
    today.bindings = [{ source: 'codex', subscriptionRef: ref, state: 'bound', sessions: 3, tokens: today.tokens, pricedTokens: 3000, costUsd: 0.003 }];
    today.subscriptionProjects = [{ subscriptionRef: ref, sessionCount: 3, projects: [], otherProjects: 0,
      models: today.sessions.map(({ model, modelDisplay, lastObservedAt, tokens: { total } }) =>
        ({ model, ...modelDisplay && { modelDisplay }, effort: null, lastObservedAt, tokens: total })) }];
    // The price list knows no unpublished name: their tokens share one unpriced entry.
    const models = [{ model: 'model-a', source: 'codex', pricedTokens: 3000, unpricedTokens: 0, estimatedUsd: 0.003 },
      { model: 'unknown', source: 'codex', pricedTokens: 0, unpricedTokens: 3000, estimatedUsd: null }];
    data.history.cost.models = { today: models, recent7d: models, recent30d: models };
    data.history.cost.hourly = [{ at: at(-30), source: 'codex', pricedTokens: 3000, unpricedTokens: 3000, estimatedUsd: 0.003 }];
    data.history.cost.daily = [{ at: data.calculatedOn, source: 'codex', pricedTokens: 3000, unpricedTokens: 3000, estimatedUsd: 0.003 }];
  } else if (scenario === 'alerts-unread' || scenario === 'alerts-acknowledged') {
    const account = row.accounts[0];
    const weekly = account.windows.find(window => window.role === 'weekly');
    weekly.remainingPercent = 8;
    data.subscriptions[0].accounts[0].account = structuredClone(account);
    if (scenario === 'alerts-unread') data.projection.unread.records.push({ id: 'a'.repeat(32), source: row.id,
      subscriptionRef: ref, windowId: weekly.id, severity: 'critical', expiresAt: weekly.validUntil });
  } else if (scenario === 'deck') {
    // Every Deck page has data: four subscriptions, one session each, and two published models in use.
    const tools = data.projection.rows.map(tool => ({ source: tool.id, subscriptionRef: tool.accounts[0].subscriptionRef }));
    today.sessions = tools.map(({ source, subscriptionRef }, index) => ({ ...makeSession(index, subscriptionRef), source,
      model: index % 2 ? 'model-b' : 'model-a', tokens: tokens((4 - index) * 2000), share: (4 - index) / 10 }));
    today.sessionCount = tools.length;
    today.tokens = tokens(20_000);
    today.projects = [{ ...today.projects[0], tokens: today.tokens, firstObservedAt: at(-54), lastObservedAt: at(-1) }];
    // Quota shows measured usage beside the windows, and the week resets later than the 5-hour window.
    data.history.subscriptions = data.history.subscriptions.map((entry, index) => {
      const measured = { state: 'measured', tokens: (4 - index) * 2_000_000, unit: 'total' };
      return { ...entry, usage: { today: measured, recent7d: measured, recent30d: measured } };
    });
    for (const [index, tool] of data.projection.rows.entries()) for (const window of tool.accounts[0].windows)
      if (window.role === 'weekly') Object.assign(window, { resetsAt: at((3 + index) * 24 * 60), remainingPercent: 64 - index * 12 });
    data.subscriptions = data.projection.rows.map(tool => ({ subscriptionRef: tool.accounts[0].subscriptionRef,
      accounts: [{ tool: tool.id, account: structuredClone(tool.accounts[0]) }] }));
    const spent = data.history.cost.models.today;
    data.history.cost.hourly = spent.map((entry, index) => ({ at: at(-30 - index * 60), source: entry.source,
      pricedTokens: entry.pricedTokens, unpricedTokens: 0, estimatedUsd: entry.estimatedUsd }));
    data.history.cost.daily = spent.map((entry, index) => ({ at: at(-index * 2 * 24 * 60).slice(0, 10), source: entry.source,
      pricedTokens: entry.pricedTokens, unpricedTokens: 0, estimatedUsd: entry.estimatedUsd }));
    data.details.recentSessions = ['model-a', 'model-b'].map((model, index) => ({ sessionRef: '00000000000000a' + index,
      subscriptionRef: ref, source: 'codex', model, effort: index ? 'high' : 'medium', projectLabel: null,
      lastObservedAt: at(-5 - index), totalTokens: 4000 - index * 1000 }));
  } else if (scenario === 'deck-waiting') {
    // No subscription yet. The host separately reports the detected tool that waits for consent (deckTools.waiting).
    data.projection.rows = [];
    data.subscriptions = [];
    delete data.history.usage.today.bindings;
    Object.assign(today, { sessions: [], sessionCount: 0, projects: [], projectCount: 0, tokens: tokens(0) });
    data.history.subscriptions = [];
    data.history.cost.models = { today: [], recent7d: [], recent30d: [] };
    data.history.cost.hourly = data.history.cost.daily = [];
  } else throw new Error(`Unknown TE edge fixture: ${scenario}`);
  data.history.usage.recent7d = data.history.usage.recent30d = today;
  return withQuotaDisplay(data);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(process.argv[2] === 'deck-tools' ? deckTools : teEdgeFixture(process.argv[2], process.argv[3])));
}
