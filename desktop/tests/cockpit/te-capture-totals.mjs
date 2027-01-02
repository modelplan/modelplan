// SPDX-License-Identifier: MIT
// Data of the TE display captures that shows a total beside its rows (#4694). The engine makes both from the same
// records, so they agree here too.

/** The tool's models of today hold what its hours of today hold, priced and unpriced: 1M and 2M under 3M. */
export function withTodayModels(cost, source, day) {
  const model = (id, pricedTokens, unpricedTokens) =>
    ({ model: id, source, pricedTokens, unpricedTokens, estimatedUsd: pricedTokens / 1_000_000 });
  cost.models = { ...cost.models, today: [...cost.models.today.filter(entry => entry.source !== source),
    model('model-a', 600_000, 400_000), model('model-b', 2_000_000, 0)] };
  cost.daily.push({ at: day, source, pricedTokens: 2_600_000, unpricedTokens: 400_000, estimatedUsd: 2.6 });
}

const counted = sessions => {
  const total = sessions.reduce((sum, session) => sum + session.tokens.total, 0);
  return { total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true };
};

/** The range that lists these sessions, all of one project: its total, that project and every share count them. */
export function listedRange(range, sessions) {
  const tokens = counted(sessions);
  return { ...range, tokens, sessionCount: sessions.length,
    sessions: sessions.map(session => ({ ...session, share: session.tokens.total / tokens.total })),
    projects: [{ ...range.projects[0], tokens, sessions: sessions.length, running: sessions.some(session => session.running),
      sources: [...new Set(sessions.map(session => session.source))],
      subscriptionRefs: [...new Set(sessions.flatMap(session => session.subscriptionRef ?? []))] }] };
}

/** The bindings of those sessions: the linked ones together, then each unlinked one with its reason. */
export function listedBindings(sessions, reasons) {
  const linked = sessions.filter(session => session.subscriptionRef);
  const binding = (state, own) => ({ source: own[0].source, subscriptionRef: own[0].subscriptionRef, state,
    sessions: own.length, tokens: counted(own), pricedTokens: 0, costUsd: null });
  return [binding('bound', linked), ...sessions.filter(session => !session.subscriptionRef)
    .map((session, index) => ({ ...binding('unbound', [session]), reason: reasons[index] }))];
}
