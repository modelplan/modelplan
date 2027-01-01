// SPDX-License-Identifier: MIT
import { keyEffort, shortModelName } from '../../shared/runtime/model-display.js';
import { teCommonWords } from '../strings/te/common.js';
import { teModelWords } from '../strings/te/models.js';
import { teWhereWords } from '../strings/te/where.js';
import type { ModelKey } from './models.js';
import { effortMark } from './effort-mark.js';
import type { Point } from './models-page.js';

type Locale = keyof typeof teModelWords;

export function modelKeyName(key: ModelKey, peers: readonly string[]) {
  return key.unlisted ? key.model.name : shortModelName(key.model.name, peers);
}

export function modelKeyLabel(locale: Locale, entry: ModelKey, effort: string | null, detail: string | undefined, recommended: boolean, tierIndex: number) {
  const words = teModelWords[locale];
  const tier = words.knobHint.tiers[tierIndex];
  const published = !entry.unlisted && entry.model.efforts.some(level => level.effort === effort);
  return [
    entry.model.name + (entry.unlisted ? teWhereWords[locale].unlistedModel : ''),
    tier ?? (published ? detail : ''),
    recommended ? words.recommendedDisplay : '',
  ].filter(Boolean).join(' · ');
}

export function dotText(locale: Locale, key: ModelKey | undefined, models: readonly ModelKey[],
    showingPreview: boolean, displayedEffort: string | null) {
  const words = teModelWords[locale];
  const effort = showingPreview ? displayedEffort : key ? keyEffort(key.model, key.current) : null;
  const recommended = !!effort && effort === key?.model.recommended && !key?.current;
  const recommendedBase = !!key?.base && !key.current && key.base === key.model.recommended;
  const caption = showingPreview ? words.previewDisplay : key ?
    modelKeyName(key, models.map(entry => entry.model.name)) : words.emptyModelDisplay;
  const baseCaption = showingPreview && key?.base && (recommendedBase || key.current) ?
    `${recommendedBase ? words.recommendedNote : words.currentDisplay} ${effortMark(key.base)}` : '';
  const marker = key?.unlisted ? teWhereWords[locale].unlistedModel : '';
  const label = key ? `${showingPreview ? teCommonWords[locale].previewBadge : ''}${key.model.name}${marker} ${
    recommended && !showingPreview ? words.recommended : ''}${effort ? effortMark(effort) : ''}`.trimEnd() : words.emptyModelDisplay;
  const accessibleLabel = baseCaption ? `${label} · ${recommendedBase ? words.recommended + effortMark(key.base) : baseCaption}` : label;
  return { effort, caption, baseCaption, marker, accessibleLabel };
}

export function pointText(locale: Locale, key: ModelKey, point: Point, reference: number) {
  const words = teModelWords[locale];
  const cost = '×' + (point.cost / reference).toFixed(1);
  const detail = key.model.name + ' · ' + point.label + ' · ' + point.ability + ' · ' + cost;
  const measures = words.ability + ' ' + point.ability + ' · ' + words.costAxis + ' ' + cost + ' · ' + words.speed + ' ';
  const speed = point.speed === null ? '' : (point.speed * 60).toFixed(1) + ' ' + words.speedUnit;
  return {
    detail, open: detail + ' · ' + words.noSpeed,
    description: key.model.name + ' · ' + measures + (speed || words.noSpeed),
    flat: (tier: string, used: boolean, unknown: boolean) => {
      const title = tier ? key.model.name + ' · ' + tier : key.model.name;
      const usage = used ? ' · ' + words.used : unknown ? '' : ' · ' + words.unused;
      return title + usage + ' · ' + measures + (speed || '—');
    },
  };
}

export function chartNames(keys: readonly ModelKey[]) {
  const peers = keys.map(key => key.model.name);
  return (name: string) => shortModelName(name, peers);
}

export function chartLabel(key: ModelKey, tier: string) {
  return tier ? key.model.name + ' ' + tier : key.model.name;
}

export function comparisonReference(locale: Locale, name: string, tier: string, provisional: boolean) {
  const words = teModelWords[locale];
  return words.vs + name + ' ' + tier + (provisional ? words.provisional : '') + ' · ' + words.comparisonOnly;
}

export function comparisonAnswer(locale: Locale, name: string, tier: string, reasons: number[],
    values: string[], used: boolean, unknown: boolean) {
  const words = teModelWords[locale];
  const full = name + ' ' + tier;
  const columns = [words.columns.ability, words.columns.cost, words.columns.speed];
  const spoken = [...reasons.map(index => words.answers[index]), full, ...values.map((value, column) => columns[column] + ' ' + value),
    ...used ? [words.used] : unknown ? [] : [words.unused]].join(' · ');
  return { full, spoken };
}

export function chartTitle(locale: Locale, view: 'wireframe' | 'ladder' | 'levelComparison' | 'modelComparison',
    chosen: ModelKey | undefined, effort: string, counts?: { used: number; unused: number }) {
  const words = teModelWords[locale];
  const title = words.chartName(words[view], chosen?.model.name ?? '', effort, chosen?.model.recommended ?? '');
  return counts ? title + ' · ' + words.pointSummary(counts.used, counts.unused) : title;
}

export function comparisonCaptions(locale: Locale, effort: string | null, recommended: boolean, provisional: boolean) {
  const words = teModelWords[locale];
  const basis = effort ? words.vs + (recommended ? '★' : '') + effortMark(effort) + (provisional ? words.provisional : '') + ' · ' : '';
  return words.captions.map(caption => basis + caption);
}

export function entryReference(locale: Locale, name: string, tier: string) {
  const prefix = teModelWords[locale].vs;
  const plate = prefix + name + ' ';
  return { prefix, plate, spoken: plate + tier };
}
