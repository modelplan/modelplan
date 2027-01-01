// SPDX-License-Identifier: MIT
import { comparisonOf, hasPlotValues, plottable, pointEffort, tiers, type ModelFacts, type projectModelChart } from './model-facts.js';
import { unusedEffort, type ModelKey } from './models.js';
import type { historyWaiting } from './usage-data.js';
import { teModelWords } from '../strings/te/models.js';

/** Actions address the full chart roster, even when the plot or the answers show only a subset. */
export function modelLevelTarget(models: readonly ModelKey[], id: string, locale: keyof typeof teModelWords, description: string) {
  const index = models.findIndex(key => key.model.id === id);
  return { index, accessibleName: description + ' · ' + teModelWords[locale].ladder };
}

export interface ChartOptions {
  readonly showAll?: boolean;
  readonly wireframe?: boolean;
  readonly unfolded?: boolean;
  readonly comparisonID?: string;
}

export type Point = { effort: string; label: string; ability: number; cost: number; speed: number | null; provisional?: boolean };

export function modelPoints(key: ModelKey, compared?: string | null): Point[] {
  const levels = key.model.efforts.filter(plottable);
  let order: readonly string[] = tiers;
  // Extend only an existing flat ladder. The folded comparison and 3D use the five chart tiers.
  if (levels.length && compared && !tiers.includes(compared)) {
    const baseline = key.model.efforts.find(level => level.effort === compared);
    if (baseline && hasPlotValues(baseline)) {
      levels.push(baseline);
      order = key.ladder?.efforts ?? key.model.efforts.map(level => level.effort);
    }
  }
  return levels.map(effort => {
    const speed = effort.time !== null && effort.time > 0 ? 1 / effort.time : null;
    return { effort: effort.effort, label: effort.label, ability: effort.ability, cost: effort.cost, speed, provisional: effort.provisional };
  }).sort((a, b) => order.indexOf(a.effort) - order.indexOf(b.effort));
}

/** The entry view's points (#2098), including the eight names and the rings. */
export function comparisonPoints(models: ModelKey[], chosen?: ModelKey, showAll = false, facts?: ModelFacts,
  comparison = comparisonOf(models, chosen?.model.id, showAll, facts)) {
  const { mode, base, points } = comparison;
  const keys = new Map(models.filter(key => !key.chartExcluded).map(key => [key.model.id, key]));
  const entries = points.map(({ modelId, effort, label, ability, cost, time, provisional, used, named, answer }) => {
    const key = keys.get(modelId)!;
    const point: Point = { effort, label, ability, cost, speed: time === null ? null : 1 / time, provisional };
    return { key, point, used, named, answer, lit: key === chosen && effort === base?.effort };
  });
  return { mode, used: entries.filter(entry => entry.used), rings: entries.filter(entry => !entry.used),
    named: new Set(entries.filter(entry => entry.named).map(entry => entry.key)),
    count: models.filter(key => !key.unused && !key.chartExcluded).length };
}

/** The unstarred fallback tier, taken only from the levels the chart can plot. */
export const referenceEffort = (key: ModelKey | undefined) => key && unusedEffort(key) ? pointEffort(key) ?? null : null;

/** Both views start with the comparison's models. A single model can contribute several levels. */
export function ladderPlan(models: ModelKey[], chosen: ModelKey | undefined, comparison: ReturnType<typeof comparisonPoints>, unfolded: boolean) {
  const drawn = new Set([...comparison.used, ...comparison.rings].map(entry => entry.key));
  const ladders = models.filter(key => drawn.has(key) || key === chosen && !key.chartExcluded).map(key => {
    const points = modelPoints(key, unfolded && key === chosen ? key.base : null);
    const reference = points.find(point => point.effort === pointEffort(key));
    const current = points.find(point => point.effort === (key.current ?? referenceEffort(key)));
    // An unlit catalogue model stands at its published reference tier, without a current-use pole.
    const catalogue = key.unused && key !== chosen && reference;
    return { key, points, shown: catalogue ? [catalogue] : points, tip: catalogue ? undefined : current };
  });
  const available = ladders.flatMap(group => group.points);
  const focused = ladders.find(group => group.key === chosen);
  return { ladders, available, focused };
}

type Chart = ReturnType<typeof projectModelChart> & {
  readonly waiting: ReturnType<typeof historyWaiting>;
  readonly notice?: string;
  readonly providerNotice?: string;
  readonly toolUse: string;
  readonly offerHistory: boolean;
  readonly settingsNotice?: string;
};

/** The chart can mark a base even when the dial has no lit key. Keep those selections distinct. */
export function projectModelsPage(lit: ModelKey | undefined, chart: Chart, options: ChartOptions) {
  const { keys, waiting, notice, toolUse, settingsNotice } = chart;
  const { showAll = false, wireframe, unfolded, comparisonID } = options;
  const facts = { ...chart.facts, unfolded, chartOnly: !lit, pressable: lit?.ladder?.efforts };
  const initial = comparisonOf(keys, lit?.model.id, showAll, facts);
  const strongest = !lit && !wireframe ? initial.base?.modelId : undefined;
  const selected = keys.find(entry => entry.model.id === (lit?.model.id ?? strongest));
  const key = selected ?? lit;
  const comparison = !lit && key ? comparisonOf(keys, key.model.id, showAll, facts) : initial;
  const other = keys.find(entry => entry.model.id === comparisonID && entry !== key);
  const unscored = selected && selected.publicationStatus !== 'scored';
  const used = keys.filter(entry => !entry.unused && !entry.chartExcluded);
  const missing = used.filter(entry => !entry.chartEffort && !entry.earlier);
  const earlier = used.filter(entry => entry.earlier);
  const unscoredCount = missing.filter(entry => entry.publicationStatus !== 'scored').length;
  const emptyNotice = key || settingsNotice ? undefined : toolUse || notice;
  const beside = toolUse && keys.length ? 'tool' : waiting.notice && !notice ? 'waiting' : undefined;
  return { ...chart, facts, comparison, key, other, selected, unscored, missing, earlier, unscoredCount,
    count: used.length, emptyNotice, beside };
}

type ModelsPage = ReturnType<typeof projectModelsPage>;

/** A capped ranking can hide use. A waiting tool also rules out a claim of zero use across the scope. */
export function modelLegend(page: ModelsPage, wireframe: boolean, hasCatalogue: boolean, showingEntry: boolean) {
  const { keys, facts, key, comparison, waiting, offerHistory, settingsNotice } = page;
  const unknown = new Set(facts.read ? keys.filter(entry => entry.useUnknown).map(entry => entry.model.id) : []);
  const unfilled = key && !wireframe ? comparison.points.filter(point => !point.used &&
    (showingEntry || comparison.mode !== 'levels' || point.modelId !== key.model.id)) : [];
  const rings = unfilled.some(point => !unknown.has(point.modelId));
  const nothingUsed = !!key && !wireframe && comparison.mode === 'models' && !comparison.usedCount &&
    !unknown.size && (showingEntry || rings);
  const ringed = wireframe ? hasCatalogue : unfilled.length > 0;
  const history = !facts.read && !settingsNotice;
  const showNote = !settingsNotice && !offerHistory && (wireframe ||
    (rings || nothingUsed) && !(nothingUsed && facts.read && waiting.tools.size));
  return { ringed, showNote, nothingUsed, history };
}
