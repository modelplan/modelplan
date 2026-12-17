// SPDX-License-Identifier: MIT

/** One ladder of a published model with every level against `base`. */
function ladderTargets(published, base) {
  return published.efforts.map(level => {
    const abilityDelta = level.ability - base.ability;
    const abilityRelative = base.ability > 0 ? abilityDelta / base.ability : null;
    return { effort: level.effort, abilityBaseline: base.ability, abilityTarget: level.ability, abilityDelta,
      abilityRelative, ...(base.ability > 0 ? { abilityRatio: level.ability / base.ability } : {}), abilityPercent: abilityRelative === null ? null : Math.round(abilityRelative * 100),
      costCurrent: base.cost, costTarget: level.cost, costRatio: base.cost > 0 ? level.cost / base.cost : null,
      timeCurrent: base.time, timeTarget: level.time, speedRatio: base.time > 0 && level.time > 0 ? base.time / level.time : null };
  });
}

/** The same scene when the engine knows no model's current effort: ladders only against the recommended one. */
export function withoutCurrentEfforts(data) {
  const { effortComparisons, publication, publishedModels } = withEffortComparisons(data).details;
  const strip = scopes => scopes.map(scope => ({ ...scope, models: scope.models.map(model => ({ ...model, current: null })) }));
  const used = new Set(effortComparisons.recent30d.flatMap(scope => scope.models.map(model => model.model)));
  const models = new Map([...publishedModels ?? [], ...publication.models].map(model => [model.id, model]));
  data.details.effortComparisons = { ...effortComparisons, today: strip(effortComparisons.today),
    recent7d: strip(effortComparisons.recent7d), recent30d: strip(effortComparisons.recent30d), ladders: [],
    fallbackLadders: [...models.values()].flatMap(model => {
      const base = model.efforts.find(level => level.effort === model.recommended);
      if (!base || !used.has(model.id)) return [];
      return [{ model: model.id, current: '', baseline: { effort: base.effort, basis: 'recommended' },
        efforts: model.efforts.map(level => level.effort), targets: ladderTargets(model, base) }];
    }) };
  return data;
}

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
      const targets = ladderTargets(published, base);
      ladders.set(model + ':' + effort, { model, current: effort, efforts: targets.map(level => level.effort), targets });
    }
    return { scope, models: [...ranked.values()].sort((a, b) => b.tokens - a.tokens), otherModels: 0 };
  });
  data.details.effortComparisons = { publicationId: publication.publicationId, today: scopes, recent7d: scopes,
    recent30d: scopes, ladders: [...ladders.values()], truncated: false };
  return data;
}
