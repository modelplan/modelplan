// SPDX-License-Identifier: MIT
import type { WireCockpitPublicationModel } from '../../../generated/wire.js';

type ComparisonModel = {
  model: Pick<WireCockpitPublicationModel, 'id' | 'name' | 'recommended'> & {
    efforts: readonly Pick<WireCockpitPublicationModel['efforts'][number], 'effort' | 'label' | 'ability' | 'cost'>[];
  };
  used: boolean;
  /** Last known use in this scope, in epoch milliseconds, including outside the selected range. */
  lastUsedAt?: number;
  usedEfforts?: ReadonlySet<string>;
};

type Options = {
  /** Omit for all subscriptions. The caller supplies the catalogue and usage for the current scope. */
  subscriptionModelIds?: ReadonlySet<string>;
  selectedModelId?: string;
};

type Point = {
  modelId: string;
  name: string;
  effort: string;
  label: string;
  ability: number;
  cost: number;
  used: boolean;
};

const closeGap = 0.815;
const maxNames = 8;
const minPoints = 4;
const strongerThan = (point: Point, base: Point) => point.ability > base.ability + closeGap;

function pointFor({ model }: ComparisonModel, level: ComparisonModel['model']['efforts'][number], used: boolean): Point | undefined {
  const { effort, label, ability, cost } = level;
  if (ability === null || !Number.isFinite(ability) || cost === null || !Number.isFinite(cost) || cost <= 0) return;
  return { modelId: model.id, name: model.name, effort, label, ability, cost, used };
}

function wasBeaten(point: Point, other: Point) {
  return (other.cost < point.cost && !strongerThan(point, other)) ||
    (other.cost === point.cost && strongerThan(other, point));
}

function answer(point: Point | undefined, base: Point) {
  return point ? {
    point,
    abilityDelta: point.ability - base.ability,
    costRatio: point.cost / base.cost,
    close: !strongerThan(point, base) && !strongerThan(base, point),
  } : null;
}

/** Compare published levels using range-ranked usage and its scoped catalogue. */
export function buildModelsComparison(models: readonly ComparisonModel[], options: Options = {}) {
  const { selectedModelId, subscriptionModelIds } = options;
  const scoped = models.filter(({ model }) => !subscriptionModelIds || subscriptionModelIds.has(model.id));
  const usedCount = scoped.filter(entry => entry.used).length;
  const single = subscriptionModelIds?.size === 1 ? scoped[0] : undefined;
  const mode = single ? 'levels' : 'models';
  const candidates = scoped.flatMap(entry => entry.model.efforts.flatMap(level => {
    if (!single && level.effort !== entry.model.recommended) return [];
    const point = pointFor(entry, level, single ? entry.usedEfforts?.has(level.effort) === true : entry.used);
    return point ? [{ point, entry }] : [];
  }));

  const strongest = [...candidates].sort((a, b) => b.point.ability - a.point.ability)[0];
  const recent = candidates.flatMap(candidate => {
    const at = candidate.entry.lastUsedAt;
    return at !== undefined && Number.isFinite(at) ? [{ candidate, at }] : [];
  }).sort((a, b) => b.at - a.at)[0]?.candidate;
  const chosen = single
    ? candidates.find(({ point }) => point.effort === single.model.recommended) ?? strongest
    : candidates.find(({ point }) => point.modelId === selectedModelId) ??
      candidates.find(({ point }) => point.used) ?? recent ?? strongest;
  const base = chosen?.point;
  if (!base) return { mode, points: [], base, usedCount, verdict: null,
    answers: { cheapestStronger: null, strongestCheaper: null } };

  let points = candidates.map(({ point }) => point);
  if (!single && !base.used) points = [base, ...points.filter(point => point !== base)];
  if (!single && subscriptionModelIds?.size !== 2) {
    const primary = points.filter(point => point.used || point === base);
    const unused = points.filter(point => !point.used && point !== base);
    const alternatives = unused.filter(point => !primary.some(other => wasBeaten(point, other)));
    points = [...primary, ...alternatives.slice(0, Math.max(0, maxNames - primary.length))];
    if (points.length < minPoints) {
      const beaten = unused.filter(point => !alternatives.includes(point));
      points.push(...beaten.slice(0, minPoints - points.length));
    }
  }

  const peers = points.filter(point => point !== base);
  const cheapestStronger = peers.filter(point => strongerThan(point, base))
    .sort((a, b) => a.cost - b.cost || b.ability - a.ability)[0];
  const strongestCheaper = peers.filter(point => point.cost < base.cost)
    .sort((a, b) => b.ability - a.ability || a.cost - b.cost)[0];
  const verdict = !cheapestStronger ? 'no-stronger' :
    cheapestStronger.cost < base.cost ? 'stronger-cost-less' :
    cheapestStronger.cost === base.cost ? 'stronger-at-same-cost' : 'stronger-cost-more';
  const names = new Set([base, ...peers.slice(0, maxNames - 1)]);
  return {
    mode,
    points: points.map(point => ({ ...point, named: names.has(point) })),
    base,
    usedCount,
    verdict,
    answers: { cheapestStronger: answer(cheapestStronger, base), strongestCheaper: answer(strongestCheaper, base) },
  };
}
