// SPDX-License-Identifier: MIT
import { teModelWords } from '../strings/te/models.js';
import type { WireCockpitData } from '../../generated/wire.js';
import { providerCatalogue } from '../../generated/providers.js';
import { displayEffort, shortModelName } from '../../shared/runtime/model-display.js';
import { hasHiddenMembers } from '../members.js';
import { memberModelList } from '../plan-models.js';
import type { CockpitRange } from '../range.js';
import { buildModelsComparison } from './models-comparison.js';
import { modelAdmission, modelKeys, publishedModelLookup, selectedModelID, type ModelKey } from './models.js';
import type { QuotaRow } from './quota.js';

export const tiers = ['low', 'medium', 'high', 'xhigh', 'max'];

/** What the keys alone do not say about the current scope. */
export type ModelFacts = {
  subscription?: boolean;
  lastUsedAt?: ReadonlyMap<string, number>;
  usedEfforts?: ReadonlyMap<string, ReadonlySet<string>>;
  unfolded?: boolean;
  chartOnly?: boolean;
  pressable?: readonly string[];
  read?: boolean;
  threeD?: boolean;
  knobLearned?: boolean;
  threeDLearned?: boolean;
};

/** Each instruction lasts until its own control has been used. Keep the existing short forms for fitting. */
export function modelTeaching(facts: ModelFacts, locale: keyof typeof teModelWords, pair: boolean): readonly string[] {
  const words = teModelWords[locale];
  const teach3D = facts.threeD && !facts.threeDLearned;
  if (facts.chartOnly || facts.knobLearned) return teach3D ? [words.threeDHint] : [];
  const forms = pair ? words.pairHints : words.entryHints;
  return teach3D ? forms : forms.slice(1);
}

/** History is read only for subscriptions with a binding in the scope. */
export function historyRead(data: WireCockpitData | undefined, rows: readonly QuotaRow[]) {
  const history = data?.history;
  return history?.coverage === 'local-history' &&
    history.subscriptions.some(binding => rows.some(row => row.id === binding.subscriptionRef));
}

/**
 * A model with no recorded use counts as unused only if every account offering it has a history binding
 * and its tool is not waiting for permission.
 */
export function unreadUnknown(keys: readonly ModelKey[], data: WireCockpitData | undefined, rows: readonly QuotaRow[],
  waiting: ReadonlySet<string>): readonly ModelKey[] {
  if (!data || !historyRead(data, rows)) return keys;
  const read = (row: QuotaRow) => !waiting.has(row.row.id) && historyRead(data, [row]);
  if (!waiting.size && rows.every(read)) return keys;
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const carriers = rows.flatMap(row => row.account?.subscriptionRef === row.id && verified.has(row.id) ? [{
    read: read(row),
    makerIDs: providerCatalogue.providers.find(provider => provider.id === row.row.id)?.defaultMakers ?? [],
    models: memberModelList(data, row.row.id, row.account.plan.id, row.account.subscriptionRef),
  }] : []);
  const developers = publishedModelLookup(data.details);
  return keys.map(key => {
    if (!key.unused || key.useUnknown) return key;
    const developer = developers.get(key.model.id)?.developerId;
    const offering = carriers.filter(carrier => carrier.models ? carrier.models.has(key.model.id) :
      (carrier.makerIDs as readonly string[]).includes(developer ?? ''));
    return offering.length && offering.every(carrier => carrier.read) ? key : { ...key, useUnknown: true };
  });
}

/** Last use can predate the range. Observed levels are limited to the selected range. */
export function modelUsage(data: WireCockpitData | undefined, rows: readonly QuotaRow[], selected: boolean,
  range: CockpitRange, now: number) {
  const lastUsedAt = new Map<string, number>();
  const usedEfforts = new Map<string, Set<string>>();
  if (!data) return { lastUsedAt, usedEfforts };
  const hidden = !selected && hasHiddenMembers(data);
  const { refs, session: admitted, unbound, ranking } = modelAdmission(data, rows, !selected);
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
    if (admitted(session) && (!hidden || session.subscriptionRef !== null) && !('modelApprox' in session && session.modelApprox)) {
      note(session.model, session.effort, session.lastObservedAt);
    }
  }
  for (const window of windows) {
    for (const scope of window?.subscriptionProjects ?? []) {
      if (refs.has(scope.subscriptionRef)) for (const model of scope.models ?? []) note(model.model, model.effort, model.lastObservedAt);
    }
    for (const model of unbound(window) ?? []) note(model.model, model.effort, model.lastObservedAt);
  }
  const comparisons = data.details?.effortComparisons;
  const scope = selected ? [...refs][0] : hidden ? undefined : 'all';
  for (const period of comparisons ? ['today', 'recent7d', 'recent30d'] as const : []) {
    const ranked = ranking(period, scope);
    for (const entry of [...ranked?.models ?? [], ...ranked?.liveModels ?? []]) {
      if (entry.current) note(entry.model, entry.current.effort, entry.current.observedAt);
    }
  }
  return { lastUsedAt, usedEfforts };
}

type Level = ModelKey['model']['efforts'][number];
export const hasPlotValues = (level: Level): level is Level & { ability: number; cost: number } =>
  level.ability !== null && level.cost !== null && level.cost > 0;

/** The one filter for what the chart can draw: its points and the reference tier its labels name. */
export const plottable = (level: Level): level is Level & { ability: number; cost: number } =>
  tiers.includes(level.effort) && hasPlotValues(level);

/** A chart fallback alone does not make a recommendation. */
export const pointEffort = (key: ModelKey) =>
  displayEffort(key.model.efforts.filter(plottable), key.model.recommended).effort?.effort;

export const unplottedModels = (keys: readonly ModelKey[]) =>
  keys.filter(key => !key.unused && !key.chartExcluded && !pointEffort(key));

export const unscoredCount = (keys: readonly ModelKey[]) => unplottedModels(keys).length;

export function comparisonOf(keys: readonly ModelKey[], selectedModelId: string | undefined, showAll: boolean,
  facts: ModelFacts = {}) {
  const models = keys.filter(key => !key.chartExcluded).flatMap(key => {
    const efforts = key.model.efforts.filter(plottable);
    const recommended = pointEffort(key);
    if (!recommended) return [];
    const usedEfforts = new Set(facts.usedEfforts?.get(key.model.id));
    if (key.current) usedEfforts.add(key.current);
    return [{ model: { id: key.model.id, name: key.model.name, recommended, efforts }, used: !key.unused, extra: key.extra, useUnknown: key.useUnknown,
      offeredBy: key.offeredBy, lastUsedAt: facts.lastUsedAt?.get(key.model.id), usedEfforts }];
  });
  const comparison = buildModelsComparison(models, { selectedModelId, showAll,
    subscriptionModelIds: facts.subscription ? new Set(models.map(entry => entry.model.id)) : undefined });
  return { ...comparison, models };
}

export interface ModelOptions {
  readonly rows: QuotaRow[];
  readonly range: CockpitRange;
  readonly now: number;
  readonly all: boolean;
  readonly currentDay: boolean;
  readonly onModels: boolean;
  readonly allModels3D?: boolean;
  readonly showAll: boolean;
  readonly entering: boolean;
  readonly previousUnused: boolean;
  readonly modelID: string;
  readonly pickedModelID: string;
}

/** Keys follow the visible ranking. The chart can additionally compare unused catalogue entries. */
export function projectModels(data: WireCockpitData | undefined, options: ModelOptions) {
  const { rows, range, now, all, currentDay, onModels, showAll, entering } = options;
  let { pickedModelID, modelID } = options;
  const includeUnused = onModels || options.previousUnused || !!pickedModelID;
  const chartModels = data ? modelKeys(data, rows, range, now, all, currentDay, includeUnused, showAll, true) : [];
  const keys = (id: string) => chartModels.filter(entry => !entry.unused || entry.model.id === id);
  if (options.allModels3D) return { chartModels, models: keys(''), modelID: '', pickedModelID: '' };
  let models = keys(pickedModelID || modelID);
  if (pickedModelID && data && rows.length && !models.some(entry => entry.model.id === pickedModelID)) pickedModelID = '';

  // #2119: keep a lit key across a range change. With no observed use prefer the most recent,
  // then the strongest. Without a history reading the chart alone may mark the strongest.
  if (onModels && !pickedModelID && !chartModels.some(entry => !entry.unused && !entry.chartExcluded) &&
    (entering || !chartModels.some(entry => entry.model.id === modelID))) {
    const usage = modelUsage(data, rows, !all, range, now);
    const base = comparisonOf(chartModels, undefined, showAll, usage).base?.modelId;
    const listed = chartModels.some(entry => entry.model.id === base && !entry.useUnknown);
    modelID = base && listed && (historyRead(data, rows) || usage.lastUsedAt.has(base)) ? base : '';
    models = keys(modelID);
  }
  const wanted = pickedModelID || (entering ? '' : modelID);
  if (wanted !== modelID || !models.some(entry => entry.model.id === modelID)) {
    modelID = data ? selectedModelID(wanted, models, data, rows, all, now) : '';
  }
  return { chartModels, models, modelID, pickedModelID } as const;
}

export type ModelsPageModel = ReturnType<typeof projectModels>;

export interface DisplayModel extends ModelKey {
  readonly earlier?: { asOf: string; effort: string | null; ability: number };
  readonly successorID?: string;
  readonly fullName: string;
  readonly shortName: string;
  readonly publicationStatus: 'unlisted' | 'unscored' | 'scored';
  readonly observedEffort: string | null;
  readonly recommendedEffort: string | null;
  readonly chartEffort: string | null;
  readonly provisional: boolean;
  readonly usage: 'used' | 'unused' | 'unknown';
  readonly coverage: 'observed' | 'read' | 'unknown';
}

function successor(model: ModelKey['model'], keys: readonly ModelKey[]) {
  if (!model.lineageId || !['older', 'retired'].includes(model.lineageStatus ?? '')) return;
  const matches = keys.filter(key => !key.chartExcluded).map(key => key.model)
    .filter(candidate => candidate.lineageId === model.lineageId && candidate.lineageStatus === 'current');
  if (matches.length === 1) return matches[0].id;
  const preferred = matches.filter(candidate => candidate.defaultSelected);
  return preferred.length === 1 ? preferred[0].id : undefined;
}

/** Resolve history coverage before describing any catalogue-only model as unused. */
export function projectModelChart(data: WireCockpitData | undefined, rows: readonly QuotaRow[], subscription: boolean,
  range: CockpitRange, now: number, models: readonly ModelKey[], waiting: ReadonlySet<string>) {
  const read = historyRead(data, rows);
  const facts = { subscription, read, ...modelUsage(data, rows, subscription, range, now) };
  const peers = models.map(key => key.model.name);
  const keys = unreadUnknown(models, data, rows, waiting).map((key): DisplayModel => {
    const { model } = key;
    const chartEffort = pointEffort(key) ?? null;
    const unknown = !read || key.useUnknown;
    const scored = model.efforts.some(level => level.ability != null);
    const earlier = !scored && !key.unlisted ? model.earlierScore : undefined;
    return {
      ...key, fullName: model.name, shortName: key.unlisted ? model.name : shortModelName(model.name, peers),
      publicationStatus: key.unlisted ? 'unlisted' : scored ? 'scored' : 'unscored',
      successorID: scored ? undefined : successor(model, models),
      earlier: earlier && Number.isFinite(earlier.ability) && earlier.asOf ?
        { asOf: earlier.asOf, effort: earlier.effort, ability: earlier.ability } : undefined,
      observedEffort: key.current,
      recommendedEffort: scored ? model.efforts.find(level => level.star || level.effort === model.recommended)?.effort ?? null : null,
      chartEffort, provisional: model.efforts.some(level => level.effort === chartEffort && level.provisional),
      usage: !key.unused ? 'used' : unknown ? 'unknown' : 'unused',
      coverage: !key.unused ? 'observed' : unknown ? 'unknown' : 'read',
    };
  });
  return { keys, facts };
}
