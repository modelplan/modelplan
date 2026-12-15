// SPDX-License-Identifier: MIT

// Supply the engine DTO for synthetic scenes whose recent observations are all on the fixture day.
// Tests with different evidence, rankings or ranges can provide their own DTO.
export function withEffortComparisons(data, sessions = data.details.recentSessions ?? []) {
  const { publication, publishedModels } = data.details;
  const models = new Map([...publishedModels ?? [], ...publication.models].map(model => [model.id, model]));
  const ladders = new Map();
  const scopes = ['all', ...data.subscriptions.map(subscription => subscription.subscriptionRef)].map(scope => {
    const ranked = new Map();
    for (const session of sessions) {
      if (scope !== 'all' && session.subscriptionRef !== scope) continue;
      const { model, effort, source, lastObservedAt: observedAt, totalTokens } = session;
      const previous = ranked.get(model);
      const published = models.get(model);
      const base = published?.efforts.find(level => level.effort === effort);
      const current = base ? { effort, basis: 'live', source, observedAt } : null;
      ranked.set(model, { model, tokens: (previous?.tokens ?? 0) + totalTokens,
        current: previous?.current?.observedAt > observedAt ? previous.current : current });
      if (!base || ladders.has(model + ':' + effort)) continue;
      const targets = published.efforts.map(level => {
        const abilityDelta = level.ability - base.ability;
        const abilityRelative = base.ability > 0 ? abilityDelta / base.ability : null;
        return { effort: level.effort, abilityBaseline: base.ability, abilityTarget: level.ability, abilityDelta,
          abilityRelative, abilityPercent: abilityRelative === null ? null : Math.round(abilityRelative * 100),
          costCurrent: base.cost, costTarget: level.cost, costRatio: base.cost > 0 ? level.cost / base.cost : null,
          timeCurrent: base.time, timeTarget: level.time, speedRatio: base.time > 0 && level.time > 0 ? base.time / level.time : null };
      });
      ladders.set(model + ':' + effort, { model, current: effort, efforts: targets.map(level => level.effort), targets });
    }
    return { scope, models: [...ranked.values()].sort((a, b) => b.tokens - a.tokens), otherModels: 0 };
  });
  data.details.effortComparisons = { publicationId: publication.publicationId, today: scopes, recent7d: scopes,
    recent30d: scopes, ladders: [...ladders.values()], truncated: false };
  return data;
}
