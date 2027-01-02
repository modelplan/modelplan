// SPDX-License-Identifier: MIT
import { comparableAcrossModels, displayEffort } from '../../../../shared/runtime/model-display.js';
import { chartNames, comparisonReference, comparisonCaptions } from '../../../display/model-text.js';
import { comparisonDestination } from '../../../display/models-comparison.js';
import { earlierScoreOf, hasScore, type DisplayModel } from '../../../display/model-facts.js';
import { leadName, leadRow, modelNameHTML, unlistedHTML, unlistedNameHTML } from '../label.js';
import { teWhereWords } from '../../../strings/te/where.js';
import { teCommonWords, tePageNames } from '../../../strings/te/common.js';
import { teModelWords } from '../../../strings/te/models.js';
import { effortMark } from '../dot.js';
import { bar } from '../page.js';
import { unusedEffort, type ModelKey } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

// Ruling 1216 A3: the multiplier sign leads, one decimal, two below ×0.2 (×1.0, ×1.3, ×0.13).
export const multiplier = (ratio: number | null | undefined) => ratio == null ? '—' : '×' + ratio.toFixed(ratio < 0.2 ? 2 : 1);

const clampCells = (cells: number) => Math.max(1, Math.min(12, Math.round(cells)));
const numbers = (list: readonly (number | null | undefined)[]) => list.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
/** Ruling 1216 A2: one scale per model, over every tier of its ladder, so the accent frame never moves when the knob turns.
 *  Cost and speed: round(ratio / largest ratio × 12). Ability: round(3 + (percent − lowest) / max(14, highest − lowest) × 9). */
function barScale(targets: readonly { costRatio?: number | null; speedRatio?: number | null; abilityPercent?: number | null }[]) {
  const ratios = (pick: (target: typeof targets[number]) => number | null | undefined) => {
    const top = Math.max(1, ...numbers(targets.map(pick)));
    return (ratio: number | null | undefined) => ratio == null || ratio <= 0 ? 0 : clampCells(ratio / top * 12);
  };
  const percents = numbers([0, ...targets.map(target => target.abilityPercent)]);
  const low = Math.min(...percents), span = Math.max(14, Math.max(...percents) - low);
  return {
    ability: (percent: number | null | undefined) => percent == null ? 0 : clampCells(3 + (percent - low) / span * 9),
    cost: ratios(target => target.costRatio),
    speed: ratios(target => target.speedRatio),
  };
}

export function abilityChange(change: number | null | undefined) {
  if (change == null) return '—';
  const sign = change === 0 ? '±' : change < 0 ? '−' : '+';
  return `${sign}${Math.abs(change)}%`;
}

/** What Models says in place of figures it does not have: that there is no score yet, or what an earlier one was. */
export function missingScoreWords(earlier: DisplayModel['earlier'], locale: keyof typeof teModelWords) {
  const words = teModelWords[locale];
  if (!earlier) return `<p data-role="te-no-score">${html(words.noScoreYet)}</p>`;
  return `<p>${html(words.earlierBenchmark(earlier.asOf))}</p>
    <p>${earlier.effort ? html(effortMark(earlier.effort)) + ' · ' : ''}${html(words.columns.ability)} ${earlier.ability} · ${html(words.columns.cost)} — · ${html(words.columns.speed)} —</p>
    <p class="te-muted">${html(earlier.effort ? words.earlierLimits : words.earlierLimitsNoLevel)}</p>`;
}

export function compare(c: TE, key: ModelKey, markCurrent = false, hint = '', chartHint = '') {
  const showing = c.preview && !c.holdingDial;
  const unused = unusedEffort(key);
  const baseEffort = key.base ?? unused;
  const effort = showing ? c.preview : baseEffort;
  const current = !!key.base && key.current === key.base && key.ladder?.current === key.base;
  const recommended = !current && !!key.base && key.base === key.model.recommended;
  const targets = key.ladder?.targets ?? [];
  const baseline = targets.find(target => target.effort === baseEffort);
  const target = targets.find(target => target.effort === effort);
  const scale = barScale(targets);
  const measures = [
    [c.text('ability'), abilityChange(target?.abilityPercent),
      scale.ability(target?.abilityPercent), scale.ability(baseline?.abilityPercent)],
    [c.text('cost'), multiplier(target?.costRatio), scale.cost(target?.costRatio), scale.cost(baseline?.costRatio)],
    [c.text('speed'), multiplier(target?.speedRatio), scale.speed(target?.speedRatio), scale.speed(baseline?.speedRatio)],
  ] as const;
  const words = teModelWords[c.appearance.locale];
  const star = '<i class="star">★</i>';
  const baseStar = key.base && key.base === key.model.recommended ? star : '';
  const badgeStar = !showing && (recommended || markCurrent) ? baseStar : '';
  const badgeText = showing ? teCommonWords[c.appearance.locale].previewBadge : current ? words.current : '';
  const badge = effort ? `<span class="te-badge">${badgeText}${badgeStar}${html(effortMark(effort))}</span> ` : '';
  const note = showing ? words.compareOnly : hint;
  const base = html(effortMark(baseEffort));
  const provisional = key.model.efforts.some(level => level.effort === baseEffort && !comparableAcrossModels(level));
  const marker = recommended ? words.recommendedMark : current ? words.nowMark : '';
  const captions = comparisonCaptions(c.appearance.locale, baseEffort, recommended, provisional);
  const name = modelNameHTML(key.model.name, chartNames(c.models ?? [])(key.model.name), 'span', 'te-compare-name');
  const entry = comparisonDestination(key.model.id, c.chartModels ?? []);
  const destination = c.screenPage === 3 ? undefined : entry;
  const title = leadName(name, !!destination, leadRow('model-comparison', undefined, destination));
  const head = `<h2 class="te-compare-head">${badge}${title}${note ? `<small>${html(note)}</small>` : ''}${chartHint}</h2>`;
  // A model with a Models entry and no figures says what Models says; its dashes would read as a failed reading.
  if (entry && !hasScore(key.model)) return head + '\n      ' + missingScoreWords(earlierScoreOf(key), c.appearance.locale);
  return `${head}
      <div class="te-comparison">${measures.map(([label, result, cells, baseCells], index) => {
      const needle = baseCells > 0 ? baseCells - 1 : undefined;
      return `<div><span>${label}</span><strong data-role="comparison-value">${result}</strong>
          ${bar(cells / 12 * 100, 12, needle)}${needle === undefined ? '' : `<em data-role="comparison-now"${recommended ? ' class="te-recommended-basis"' : ''} data-now-left="${needle * 11 + 5}">${marker}${baseStar}${base}</em>`}
          <small title="${html(captions[index])}">${captions[index]}</small></div>`;
    }).join('')}</div>`;
}

export function compareModels(c: TE, selected: ModelKey, other: ModelKey, read = true) {
  const reference = displayEffort(selected.model.efforts, selected.model.recommended);
  const comparison = displayEffort(other.model.efforts, other.model.recommended);
  const baseline = reference.effort, target = comparison.effort;
  if (!baseline || !target) return;
  const words = teModelWords[c.appearance.locale];
  const ratio = (a: number | null, b: number | null) => a != null && b != null && b > 0 ? a / b : null;
  const ability = ratio(target.ability, baseline.ability);
  const abilityPercent = ability == null ? null : Math.round((ability - 1) * 100);
  const costRatio = ratio(target.cost, baseline.cost);
  const speedRatio = ratio(baseline.time, target.time);
  const scale = barScale([{ abilityPercent, costRatio, speedRatio }]);
  const close = comparableAcrossModels(baseline) && comparableAcrossModels(target) &&
    Math.abs(target.ability! - baseline.ability!) <= .815;
  const measures = [
    [c.text('ability'), close ? words.close : abilityChange(abilityPercent), scale.ability(abilityPercent), scale.ability(0)],
    [c.text('cost'), multiplier(costRatio), scale.cost(costRatio), scale.cost(1)],
    [c.text('speed'), multiplier(speedRatio), scale.speed(speedRatio), scale.speed(1)],
  ] as const;
  const shortName = chartNames(c.chartModels);
  const baseTier = (reference.isStar ? '★' : '') + effortMark(baseline.effort);
  const star = comparison.isStar ? '<i class="star">★</i>' : '';
  const title = modelNameHTML(other.model.name, shortName(other.model.name), 'span', 'te-compare-name');
  // "Not used" is said only of a scope whose history was read.
  const unused = other.unused && !other.useUnknown && read ? `<span class="te-compare-unused">${words.notUsed}</span>` : '';
  const note = comparisonReference(c.appearance.locale, shortName(selected.model.name), baseTier, !comparableAcrossModels(baseline));
  return `<h2 class="te-compare-head" data-role="te-model-comparison"><span class="te-badge">${star}${effortMark(target.effort)}</span> ${title}${unused}<small>${html(note)}</small></h2>
    <div class="te-comparison">${measures.map(([label, value, cells, baseCells], index) => {
      const needle = baseCells - 1;
      return `<div><span>${label}</span><strong data-role="comparison-value">${value}</strong>
        ${bar(cells / 12 * 100, 12, needle)}<em data-role="comparison-now" data-now-left="${needle * 11 + 5}">${baseTier}</em>
        <small>${words.captions[index]}</small></div>`;
    }).join('')}</div>`;
}

export function moreModelsHTML(c: TE) {
  const marker = teWhereWords[c.appearance.locale].unlistedModel;
  // The chart's overflow can include a name on one of the first three keys.
  const shortName = chartNames(c.models);
  const choices = c.more === 'chart' ? c.models : c.models.slice(3);
  const heading = c.more === 'chart' ? tePageNames[c.appearance.locale][3] : c.text('moreModels');
  return `<h2>${heading}</h2>${choices.map((entry, index) =>
      `<button type="button" data-act="extra:${index}">${entry.unlisted ? unlistedNameHTML(entry.model.name, marker) + unlistedHTML(marker) :
        modelNameHTML(entry.model.name, shortName(entry.model.name))}</button>`).join('')}`;
}
