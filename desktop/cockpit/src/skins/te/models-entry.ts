// SPDX-License-Identifier: MIT
// #2098: what the entry view of the Models page compares, and the verdict block under its chart.
import type { WireCockpitData } from '../../../generated/wire.js';
import { displayEffort, shortModelName } from '../../../shared/runtime/model-display.js';
import { hasHiddenMembers } from '../../members.js';
import type { CockpitRange } from '../../range.js';
import { teModelWords } from '../../strings/te/models.js';
import { effortMark } from './dot.js';
import { escapeHTML as html } from './label.js';
import { buildModelsComparison } from './models-comparison.js';
import { abilityChange, multiplier } from './overlays/comparison.js';
import type { ModelKey, QuotaRow } from './quota.js';

type Locale = keyof typeof teModelWords;

export const tiers = ['low', 'medium', 'high', 'xhigh', 'max'];

/** What the keys alone do not say about the current scope. */
export type ModelFacts = {
  /** One subscription is selected: its own models, or the levels of its only model. */
  subscription?: boolean;
  lastUsedAt?: ReadonlyMap<string, number>;
  usedEfforts?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The knob is trying a level: the lit model's line shows. */
  unfolded?: boolean;
  /** No key is lit: the chart alone marks the model, whose point can still be pressed. */
  chartOnly?: boolean;
  /** #2887: the levels the knob can choose for the lit model, which the chart's levels preview when pressed. */
  pressable?: readonly string[];
};

/**
 * When each model of the scope last ran, also before the selected range, and the levels it ran at inside it.
 * All with a hidden subscription reads the visible ones only: unbound records and Go's All scope include the hidden.
 */
export function modelUsage(data: WireCockpitData | undefined, rows: readonly QuotaRow[], selected: boolean,
  range: CockpitRange, now: number) {
  const lastUsedAt = new Map<string, number>();
  const usedEfforts = new Map<string, Set<string>>();
  if (!data) return { lastUsedAt, usedEfforts };
  const hidden = !selected && hasHiddenMembers(data);
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const refs = new Set(rows.flatMap(row =>
    row.account?.subscriptionRef === row.id && verified.has(row.id) ? [row.id] : []));
  const visible = (ref: string | null) => ref === null ? !selected && !hidden : refs.has(ref);
  const today = new Date(now);
  const daysBack = range === 'today' ? 0 : range === '7d' ? 6 : 29;
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysBack).getTime();
  const note = (model: string | null, effort: string | null, observedAt: string) => {
    const at = Date.parse(observedAt);
    if (!model || !(at <= now)) return;
    lastUsedAt.set(model, Math.max(at, lastUsedAt.get(model) ?? at));
    if (effort && at >= since) usedEfforts.set(model, (usedEfforts.get(model) ?? new Set<string>()).add(effort));
  };
  const usage = data.history?.coverage === 'local-history' ? data.history.usage : undefined;
  const windows = [usage?.today, usage?.recent7d, usage?.recent30d];
  for (const session of [...windows.flatMap(window => window?.sessions ?? []),
    ...data.details?.recentSessions ?? [], ...data.details?.sessions ?? []]) {
    if (visible(session.subscriptionRef) && !('modelApprox' in session && session.modelApprox)) {
      note(session.model, session.effort, session.lastObservedAt);
    }
  }
  for (const window of windows) {
    for (const scope of window?.subscriptionProjects ?? []) {
      if (refs.has(scope.subscriptionRef)) for (const model of scope.models ?? []) note(model.model, model.effort, model.lastObservedAt);
    }
    if (visible(null)) for (const model of window?.unboundModels ?? []) note(model.model, model.effort, model.lastObservedAt);
  }
  const comparisons = data.details?.effortComparisons;
  const scope = selected ? [...refs][0] : hidden ? undefined : 'all';
  for (const window of comparisons ? [comparisons.today, comparisons.recent7d, comparisons.recent30d] : []) {
    const ranked = window.find(entry => entry.scope === scope);
    for (const entry of [...ranked?.models ?? [], ...ranked?.liveModels ?? []]) {
      if (entry.current) note(entry.model, entry.current.effort, entry.current.observedAt);
    }
  }
  return { lastUsedAt, usedEfforts };
}

const plottable = (level: ModelKey['model']['efforts'][number]) =>
  tiers.includes(level.effort) && level.ability !== null && level.cost !== null && level.cost > 0;

/** The keys keep the order slice 1 expects: used in usage order, then each subscription's strongest ★, then the rest. */
export function comparisonOf(keys: readonly ModelKey[], selectedModelId: string | undefined, showAll: boolean,
  facts: ModelFacts = {}) {
  const models = keys.filter(key => !key.chartExcluded).flatMap(key => {
    const efforts = key.model.efforts.filter(plottable);
    const recommended = displayEffort(efforts, key.model.recommended).effort?.effort;
    if (!recommended) return [];
    const usedEfforts = new Set(facts.usedEfforts?.get(key.model.id));
    if (key.current) usedEfforts.add(key.current);
    return [{ model: { id: key.model.id, name: key.model.name, recommended, efforts }, used: !key.unused,
      lastUsedAt: facts.lastUsedAt?.get(key.model.id), usedEfforts }];
  });
  const comparison = buildModelsComparison(models, { selectedModelId, showAll,
    subscriptionModelIds: facts.subscription ? new Set(models.map(entry => entry.model.id)) : undefined });
  return { ...comparison, models };
}

/**
 * The verdict and its answers about the lit model. Undefined when the lit model has no point to compare from
 * (no published score): the caller keeps the lower area it had.
 */
export function entryLower(keys: readonly ModelKey[], lit: ModelKey, showAll: boolean, facts: ModelFacts,
  locale: Locale, hint: string): string | undefined {
  const { mode, base, verdict, answers, models } = comparisonOf(keys, lit.model.id, showAll, facts);
  if (!base || base.modelId !== lit.model.id) return;
  const words = teModelWords[locale];
  const levels = mode === 'levels';
  const peers = keys.map(key => key.model.name);
  const star = (modelId: string, effort: string) => {
    const model = keys.find(key => key.model.id === modelId)!.model;
    return effort === model.recommended || model.efforts.some(level => level.effort === effort && level.star);
  };
  const tier = (modelId: string, effort: string) => (star(modelId, effort) ? '<i class="star">★</i>' : '') + effortMark(effort);
  const head = `<h2 class="te-compare-head"><span data-role="te-verdict"${verdict ? ` data-verdict="${verdict}"` : ''}>${
    html(verdict ? (levels ? words.levelVerdict : words.verdict)[verdict as keyof typeof words.verdict] : words.notCompared)}</span>${hint ? `<small>${html(hint)}</small>` : ''}</h2>`;
  // A tentative ability is not compared with another model, so there is no answer to give, and none to invent.
  if (!verdict) return head;
  // Without a published time on both sides there is no "fastest" column at all (#2098 slice 1).
  const timed = base.time !== null && models.some(entry => entry.model.efforts.some(level =>
    (levels ? level.effort !== base.effort : entry.model.id !== base.modelId && level.effort === entry.model.recommended &&
      level.provisional !== true) && level.time !== null && level.time > 0));
  const ability = (answer: NonNullable<typeof answers.fastest>) => answer.close ? words.close :
    abilityChange(base.ability > 0 ? Math.round(answer.abilityDelta / base.ability * 100) : null);
  const price = (answer: NonNullable<typeof answers.fastest>) => multiplier(answer.costRatio);
  const columns = [
    { id: 'cheapestStronger', answer: answers.cheapestStronger, gain: ability, unit: words.units.ability,
      prices: (answer: NonNullable<typeof answers.fastest>) => [words.units.cost + ' ' + price(answer)] },
    { id: 'strongestCheaper', answer: answers.strongestCheaper, gain: price, unit: words.units.cost,
      prices: (answer: NonNullable<typeof answers.fastest>) => [words.units.ability + ' ' + ability(answer)] },
    { id: 'fastest', answer: answers.fastest, gain: (answer: NonNullable<typeof answers.fastest>) => multiplier(answer.speedRatio),
      unit: words.units.speed, prices: (answer: NonNullable<typeof answers.fastest>) =>
        [words.units.cost + ' ' + price(answer), words.units.ability + ' ' + ability(answer)] },
  ].slice(0, timed ? 3 : 2).map(({ id, answer, gain, unit, prices }, index) => {
    const label = words.answers[index];
    if (!answer) return `<div data-role="te-answer" data-answer="${id}"><span>${label}</span><b data-role="te-answer-none">${words.none[index]}</b></div>`;
    const { modelId, name, effort, used } = answer.point;
    const full = name + ' ' + (star(modelId, effort) ? '★' : '') + effortMark(effort);
    // One model's levels are told apart by their level alone.
    const who = levels ? '' : `<span class="te-name">${html(shortModelName(name, peers))}</span>`;
    const spoken = [label, full, gain(answer) + ' ' + unit, ...prices(answer), used ? words.used : words.unused].join(' · ');
    return `<div data-role="te-answer" data-answer="${id}" data-model-id="${html(modelId)}" role="group" aria-label="${html(spoken)}"><span>${label}</span>
      <b title="${html(full)}">${who}<i class="te-answer-tier">${tier(modelId, effort)}</i></b>
      <strong data-role="te-answer-gain">${gain(answer)}<em>${unit}</em></strong>
      <small data-role="te-answer-price">${html(prices(answer).join(' · '))}</small></div>`;
  });
  const reference = words.vs + shortModelName(base.name, peers) + ' ' + (star(base.modelId, base.effort) ? '★' : '') + effortMark(base.effort);
  return `${head}<div class="te-verdict-answers" data-columns="${columns.length}" role="group" aria-label="${html(reference)}">${columns.join('')}</div>`;
}
