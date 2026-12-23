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

/** The engine's fallback ladder (cockpitFallbackLadder): every level against the recommended one, or for a model with
 *  no recommendation against its displayed level (highest ability, the cheaper on a tie), never as a current one. */
export function fallbackLadder(model) {
  const scored = model.efforts.filter(level => Number.isFinite(level.ability) && Number.isFinite(level.cost));
  const recommended = model.efforts.find(level => level.effort === model.recommended);
  const base = recommended ?? scored.reduce((best, level) => !best || level.ability > best.ability ||
    (level.ability === best.ability && level.cost < best.cost) ? level : best, null);
  const efforts = model.efforts.map(level => level.effort);
  return base ? { model: model.id, current: '', baseline: { effort: base.effort, basis: recommended ? 'recommended' : 'fallback' },
    efforts, targets: ladderTargets(model, base) } : { model: model.id, current: '', efforts, targets: [] };
}

/** The same scene when the engine knows no model's current effort: ladders only against the recommended one. */
export function withoutCurrentEfforts(data) {
  const { effortComparisons, publication, publishedModels } = withEffortComparisons(data).details;
  const strip = scopes => scopes.map(scope => ({ ...scope, models: scope.models.map(model => ({ ...model, current: null })) }));
  const used = new Set(effortComparisons.recent30d.flatMap(scope => scope.models.map(model => model.model)));
  const models = new Map([...publishedModels ?? [], ...publication.models].map(model => [model.id, model]));
  data.details.effortComparisons = { ...effortComparisons, today: strip(effortComparisons.today),
    recent7d: strip(effortComparisons.recent7d), recent30d: strip(effortComparisons.recent30d), ladders: [],
    fallbackLadders: [...models.values()].filter(model => used.has(model.id) && model.efforts.length).map(fallbackLadder) };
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
    recent30d: scopes, ladders: [...ladders.values()], truncated: false,
    // The engine also publishes one for each listed model no scope lists, so a selected hollow ring has numbers.
    fallbackLadders: [...models.values()].filter(model => model.efforts.length).map(fallbackLadder) };
  return data;
}

/** Every knob journey starts from the published five-effort model, seen at H in All and in the first two subscriptions. */
export function withFiveEffortSessions(data) {
  const [model] = data.details.publication.models;
  data.details.recentSessions = data.projection.rows.slice(0, 2).map((row, index) => ({
    subscriptionRef: row.accounts[0].subscriptionRef, sessionRef: '00000000000000a' + index, source: row.id,
    model: model.id, effort: 'high', projectLabel: null, lastObservedAt: '2026-11-04T11:55:00Z', totalTokens: 1000,
  }));
  return data;
}
