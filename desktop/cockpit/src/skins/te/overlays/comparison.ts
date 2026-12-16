// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teModelWords } from '../../../strings/te/models.js';
import { effortMark } from '../dot.js';
import { bar } from '../page.js';
import type { ModelKey } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

const multiplier = (ratio: number | null | undefined) => ratio == null ? '—' : ratio.toFixed(2) + '×';

function abilityChange(change: number | null | undefined) {
  if (change == null) return '—';
  const sign = change === 0 ? '±' : change < 0 ? '−' : '+';
  return `${sign}${Math.abs(change)}%`;
}

export function compare(c: TE, key: ModelKey, markCurrent = false) {
  const showing = c.preview && !c.holdingDial;
  const effort = showing ? c.preview : key.base;
  const words = teModelWords[c.appearance.locale];
  const recommended = !!key.base && !key.current;
  const basis = key.base === 'max' ? words.comparisonBasisAtMax : words.comparisonBasis;
  const target = key.base ? key.ladder?.targets.find(target => target.effort === effort) : undefined;
  const speed = target?.speedRatio ?? null;
  const measures = [
    [c.text('ability'), abilityChange(target?.abilityPercent), target?.abilityTarget, target?.abilityBaseline],
    [c.text('cost'), multiplier(target?.costRatio), target?.costTarget, target?.costCurrent],
    [c.text('speed'), multiplier(speed), speed, speed === null ? null : 1],
  ] as const;
  const star = markCurrent && !showing && effort === key.model.recommended ? '<i class="star">★</i>' : '';
  const badge = effort ? `<span class="te-badge">${showing ? teCommonWords[c.appearance.locale].previewBadge : recommended ? words.recommended : words.current}${star}${effortMark(effort)}</span> ` : '';
  return `<h2>${badge}${html(key.model.name)}</h2>
      <div class="te-comparison">${measures.map(([label, result, a, b]) => {
      const scale = Math.max(a ?? 0, b ?? 0) * 1.1;
      const shown = a == null || scale <= 0 ? 0 : a / scale;
      return `<div><span>${label}</span><strong data-role="comparison-value">${result}</strong>
          ${bar(shown * 100, 12, b == null || scale <= 0 ? undefined : Math.max(0, Math.round(b / scale * 12) - 1))}</div>`;
    }).join('')}</div>
      ${key.base ? `<p>${c.text(recommended ? 'compareRecommended' : 'compare')}${effortMark(key.base)}${basis}</p>` : ''}`;
}

export function moreModelsHTML(c: TE) {
  return `<h2>${c.text('moreModels')}</h2>${c.models.slice(3).map((entry, index) =>
      `<button type="button" data-act="extra:${index}">${html(entry.model.name)}</button>`).join('')}`;
}
