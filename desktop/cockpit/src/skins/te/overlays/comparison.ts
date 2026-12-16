// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teModelWords } from '../../../strings/te/models.js';
import { effortMark } from '../dot.js';
import { bar } from '../page.js';
import type { ModelKey } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

// Ruling 1216 A3: the multiplier sign leads, one decimal, two below ×0.2 (×1.0, ×1.3, ×0.13).
const multiplier = (ratio: number | null | undefined) => ratio == null ? '—' : '×' + ratio.toFixed(ratio < 0.2 ? 2 : 1);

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

function abilityChange(change: number | null | undefined) {
  if (change == null) return '—';
  const sign = change === 0 ? '±' : change < 0 ? '−' : '+';
  return `${sign}${Math.abs(change)}%`;
}

export function compare(c: TE, key: ModelKey, markCurrent = false, hint = '') {
  const showing = c.preview && !c.holdingDial;
  const effort = showing ? c.preview : key.current;
  const targets = key.ladder?.targets ?? [];
  const target = targets.find(target => target.effort === effort);
  const currentTarget = showing ? targets.find(target => target.effort === key.current) : target;
  const scale = barScale(targets);
  const measures = [
    [c.text('ability'), abilityChange(target?.abilityPercent), scale.ability(target?.abilityPercent), scale.ability(currentTarget?.abilityPercent)],
    [c.text('cost'), multiplier(target?.costRatio), scale.cost(target?.costRatio), scale.cost(currentTarget?.costRatio)],
    [c.text('speed'), multiplier(target?.speedRatio), scale.speed(target?.speedRatio), scale.speed(currentTarget?.speedRatio)],
  ] as const;
  const words = teModelWords[c.appearance.locale];
  const star = markCurrent && !showing && effort === key.model.recommended ? '<i class="star">★</i>' : '';
  const badge = effort ? `<span class="te-badge">${showing ? teCommonWords[c.appearance.locale].previewBadge : words.current}${star}${effortMark(effort)}</span> ` : '';
  // D26 compare19: a preview says it only compares; at rest the page's own hint (turn the knob, Models again) stands there.
  const note = showing ? words.compareOnly : hint;
  const current = key.current ? effortMark(key.current) : '—';
  const nowStar = key.current && key.current === key.model.recommended ? '<i class="star">★</i>' : '';
  return `<h2 class="te-compare-head">${badge}<span class="te-compare-name">${html(key.model.name)}</span>${note ? `<small>${html(note)}</small>` : ''}</h2>
      <div class="te-comparison">${measures.map(([label, result, cells, now], index) => {
      const needle = now > 0 ? now - 1 : undefined;
      return `<div><span>${label}</span><strong data-role="comparison-value">${result}</strong>
          ${bar(cells / 12 * 100, 12, needle)}${needle === undefined ? '' : `<em data-role="comparison-now" data-now-left="${needle * 11 + 5}">${words.nowMark}${nowStar}${current}</em>`}
          <small>${key.current ? words.vs + current + ' · ' : ''}${words.captions[index]}</small></div>`;
    }).join('')}</div>`;
}

export function moreModelsHTML(c: TE) {
  return `<h2>${c.text('moreModels')}</h2>${c.models.slice(3).map((entry, index) =>
      `<button type="button" data-act="extra:${index}">${html(entry.model.name)}</button>`).join('')}`;
}
