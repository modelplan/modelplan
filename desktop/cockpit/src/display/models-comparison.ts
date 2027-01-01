// SPDX-License-Identifier: MIT
import type { WireCockpitPublicationModel } from '../../generated/wire.js';
import type { ModelKey } from './models.js';

/** Only a listed model in the current scope can lead from its comparison to Models. */
export function comparisonDestination(id: string, chartModels: readonly ModelKey[]) {
  return chartModels.some(key => key.model.id === id && !key.unlisted && !key.chartExcluded) ? id : undefined;
}

type ComparisonModel = {
  model: Pick<WireCockpitPublicationModel, 'id' | 'name' | 'recommended'> & {
    efforts: readonly Pick<WireCockpitPublicationModel['efforts'][number],
      'effort' | 'label' | 'ability' | 'cost' | 'time' | 'provisional'>[];
  };
  used: boolean;
  /** Last known use in this scope, in epoch milliseconds, including outside the selected range. */
  lastUsedAt?: number;
  usedEfforts?: ReadonlySet<string>;
  /** Listed only because "show all models" is on: drawn, never what the verdict or an answer is chosen from. */
  extra?: boolean;
  /** A missing record cannot establish that the model was unused. */
  useUnknown?: boolean;
  offeredBy?: readonly number[];
};

type Options = {
  /** Omit for all subscriptions. The caller supplies the catalogue and usage for the current scope. */
  subscriptionModelIds?: ReadonlySet<string>;
  selectedModelId?: string;
  /** The "show all models" setting: no filter and no cap. */
  showAll?: boolean;
};

type Point = {
  modelId: string;
  name: string;
  effort: string;
  label: string;
  ability: number;
  cost: number;
  /** Published cross-model task time; null when unpublished. */
  time: number | null;
  /** A tentative ability is drawn but never compared with another model. */
  provisional: boolean;
  used: boolean;
};

const closeGap = 0.815;
const maxNames = 8;
const minPoints = 4;
const strongerThan = (point: Point, base: Point) => point.ability > base.ability + closeGap;

function pointFor({ model }: ComparisonModel, level: ComparisonModel['model']['efforts'][number], used: boolean): Point | undefined {
  const { effort, label, ability, cost } = level;
  if (ability === null || !Number.isFinite(ability) || cost === null || !Number.isFinite(cost) || cost <= 0) return;
  const time = level.time !== null && Number.isFinite(level.time) && level.time > 0 ? level.time : null;
  return { modelId: model.id, name: model.name, effort, label, ability, cost, time,
    provisional: level.provisional === true, used };
}

/** Not more expensive and not more than the tie gap weaker. */
function beats(other: Point, point: Point) {
  return !other.provisional && !point.provisional && other.cost <= point.cost && !strongerThan(point, other);
}

/** The rings and, below four points, the beaten fillers. The unused points an answer names take the first places. */
function unusedPlaces(points: readonly Point[], answered: ReadonlySet<Point>, lit: Point) {
  const used = points.filter(point => point.used);
  const unused = points.filter(point => !point.used);
  const alternatives = unused.filter(point => !used.some(other => beats(other, point)));
  const onFrontier = (point: Point) => !point.provisional && !alternatives.some(other => other !== point &&
    beats(other, point) && (other.cost < point.cost || other.ability > point.ability));
  const ranked = [...alternatives.filter(onFrontier), ...alternatives.filter(point => !onFrontier(point))];
  const room = Math.max(0, maxNames - used.length);
  // Every answer is drawn, also when the used models leave no place; a lit ring that had a place keeps it.
  const first = unused.filter(point => answered.has(point) || point === lit && ranked.slice(0, room).includes(point));
  const places = [...new Set([...first, ...ranked])].slice(0, Math.max(first.length, room));
  const beaten = unused.filter(point => !alternatives.includes(point) && !places.includes(point));
  return [...places, ...beaten.slice(0, Math.max(0, minPoints - used.length - places.length))];
}

function answer(point: Point | undefined, base: Point) {
  return point ? {
    point,
    abilityDelta: point.ability - base.ability,
    costRatio: point.cost / base.cost,
    speedRatio: base.time !== null && point.time !== null ? base.time / point.time : null,
    close: !strongerThan(point, base) && !strongerThan(base, point),
  } : null;
}

/**
 * Compare published levels. The caller passes only models the subscription still offers, the used ones first in
 * range usage order, then each subscription's strongest ★ model, then the rest by ability; that order is kept.
 */
export function buildModelsComparison(models: readonly ComparisonModel[], options: Options = {}) {
  const { selectedModelId, subscriptionModelIds, showAll } = options;
  const scoped = models.filter(({ model }) => !subscriptionModelIds || subscriptionModelIds.has(model.id));
  const usedCount = scoped.filter(entry => entry.used).length;
  // What the subscriptions offer: "show all models" adds drawings, and never changes what is said.
  const offered = scoped.filter(entry => !entry.extra);
  const single = subscriptionModelIds && offered.length === 1 &&
    !scoped.some(entry => entry.extra && entry.model.id === selectedModelId) ? offered[0] : undefined;
  const mode = single ? 'levels' : 'models';
  const candidates = scoped.flatMap(entry => entry.model.efforts.flatMap(level => {
    if (entry !== single && level.effort !== entry.model.recommended) return [];
    const point = pointFor(entry, level, entry === single ? entry.usedEfforts?.has(level.effort) === true : entry.used);
    return point ? [{ point, entry }] : [];
  }));

  const own = candidates.filter(candidate => !candidate.entry.extra);
  const byAbility = [...own].sort((a, b) =>
    Number(a.point.provisional) - Number(b.point.provisional) || b.point.ability - a.point.ability);
  const strongest = byAbility[0];
  const recent = own.flatMap(candidate => {
    const at = candidate.entry.lastUsedAt;
    return at !== undefined && Number.isFinite(at) ? [{ candidate, at }] : [];
  }).sort((a, b) => b.at - a.at)[0]?.candidate;
  const chosen = single
    ? own.find(({ point }) => point.effort === single.model.recommended) ?? strongest
    : candidates.find(({ point }) => point.modelId === selectedModelId) ??
      own.find(({ point }) => point.used) ?? recent ?? strongest;
  const base = chosen?.point;
  const none = { cheapestStronger: null, strongestCheaper: null, fastest: null };
  if (!base) return { mode, points: [], base, usedCount, verdict: null, beyondPlans: false, provisionalStronger: false,
    answers: none, rows: none };

  // The verdict and the answers are chosen from every offered model, drawn or not: a claim about "the cheapest" or
  // "none" that left models out would not be true. What they name is drawn below.
  const others = own.map(({ point }) => point).filter(point => point !== base);
  // A tentative ability holds within its own model's levels only.
  const comparable = single ? others : base.provisional ? [] : others.filter(point => !point.provisional);
  const cheapestStronger = comparable.filter(point => strongerThan(point, base))
    .sort((a, b) => a.cost - b.cost || b.ability - a.ability)[0];
  const strongestCheaper = comparable.filter(point => point.cost < base.cost)
    .sort((a, b) => b.ability - a.ability || a.cost - b.cost)[0];
  const baseTime = base.time;
  const fastest = baseTime === null ? undefined : comparable
    .flatMap(point => point.time !== null && point.time < baseTime ? [{ point, time: point.time }] : [])
    .sort((a, b) => a.time - b.time || a.point.cost - b.point.cost || b.point.ability - a.point.ability)[0]?.point;
  const verdict = !single && (base.provisional || (others.length > 0 && !comparable.length)) ? null :
    !cheapestStronger ? 'no-stronger' :
    cheapestStronger.cost < base.cost ? 'stronger-cost-less' :
    cheapestStronger.cost === base.cost ? 'stronger-at-same-cost' : 'stronger-cost-more';
  // Where nothing qualifies, the table names the nearest one instead and says so.
  const first = (order: (a: Point, b: Point) => number, list = comparable) => [...list].sort(order)[0];
  const row = (point: Point | undefined, qualified: Point | undefined) => {
    const made = answer(point, base);
    return made && { ...made, nearest: !qualified };
  };
  const timed = comparable.filter(point => point.time !== null);
  const rows = verdict === null ? none : {
    cheapestStronger: row(cheapestStronger ?? first((a, b) => b.ability - a.ability || a.cost - b.cost), cheapestStronger),
    strongestCheaper: row(strongestCheaper ?? first((a, b) => a.cost - b.cost || b.ability - a.ability), strongestCheaper),
    fastest: baseTime === null ? null : row(fastest ?? first((a, b) => a.time! - b.time! || a.cost - b.cost, timed), fastest),
  };
  const named = new Set(Object.values(rows).flatMap(entry => entry ? [entry.point] : []));
  let points = candidates.map(({ point }) => point);
  if (!single && !showAll) {
    const places = new Set(unusedPlaces(points, named, base));
    // Unknown use must leave room for known alternatives in the ordinary ring budget.
    const unknown = new Set(candidates.flatMap(({ point, entry }) => entry.useUnknown ? [point] : []));
    const drawn = new Set(points.filter(point => point.used || point === base ||
      (unknown.has(point) ? named : places).has(point)));
    // Keep the ordinary comparison intact. Add the first published point for each plan still missing.
    const covered = new Set(candidates.flatMap(({ point, entry }) => drawn.has(point) ? entry.offeredBy ?? [] : []));
    for (const { point, entry } of own) {
      if (!entry.offeredBy?.some(index => !covered.has(index))) continue;
      drawn.add(point);
      for (const index of entry.offeredBy) covered.add(index);
    }
    points = points.filter(point => drawn.has(point));
  }

  // "Nothing stronger" and "all cost more" speak of the plans: where a drawn extra model says otherwise, the head says so.
  const drawn = new Set(points);
  const beyondPlans = !single && (verdict === 'no-stronger' || verdict === 'stronger-cost-more') &&
    candidates.some(({ point, entry }) => entry.extra && drawn.has(point) && point !== base && !point.provisional &&
      strongerThan(point, base) && (verdict === 'no-stronger' || point.cost <= base.cost));
  // A stronger tentative ability was left out of the verdict, whether an offered model carries it or a drawn extra one.
  const provisionalStronger = !single && verdict !== null && candidates.some(({ point, entry }) =>
    (!entry.extra || drawn.has(point)) && point !== base && point.provisional && strongerThan(point, base));

  // Eight names: the lit point, the points the answers name, then the used models in usage order, then the unused ones.
  const peers = points.filter(point => point !== base);
  const names = new Set([base, ...new Set([...named, ...peers.filter(point => point.used), ...peers.filter(point => !point.used)])]
    .filter(Boolean).slice(0, maxNames));
  return {
    mode,
    points: points.map(point => ({ ...point, named: names.has(point), answer: named.has(point) })),
    base,
    usedCount,
    verdict,
    beyondPlans,
    provisionalStronger,
    answers: { cheapestStronger: answer(cheapestStronger, base), strongestCheaper: answer(strongestCheaper, base),
      fastest: answer(fastest, base) },
    rows,
  };
}
