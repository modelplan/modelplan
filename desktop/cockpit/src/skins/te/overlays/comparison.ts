// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teModelWords } from '../../../strings/te/models.js';
import { effortMark } from '../dot.js';
import { bar } from '../page.js';
import type { ModelKey } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function compare(c: TE, key: ModelKey, markCurrent = false) {
  const showing = c.preview && !c.holdingDial;
  const level = key.model.efforts.find(effort => effort.effort === (showing ? c.preview : key.current));
  const current = key.model.efforts.find(effort => effort.effort === key.current);
  if (!level || !current) return '';
  const speed = (time: number | null) => time !== null && time > 0 ? 1 / time : null;
  const measures = [
    [c.text('ability'), level.ability, current.ability, true],
    [c.text('cost'), level.cost, current.cost, false],
    [c.text('speed'), speed(level.time), speed(current.time), false],
  ] as const;
  const result = (a: number | null, b: number | null, ability: boolean) => {
    if (a === null || b === null || !(b > 0)) return '—';
    const ratio = a / b;
    if (!ability) return ratio.toFixed(2) + '×';
    const change = Math.round((ratio - 1) * 100);
    const sign = change === 0 ? '±' : change < 0 ? '−' : '+';
    return `${sign}${Math.abs(change)}%`;
  };
  const star = markCurrent && !showing && level.effort === key.model.recommended ? '<i class="star">★</i>' : '';
  return `<h2><span class="te-badge">${showing ? teCommonWords[c.appearance.locale].previewBadge : teModelWords[c.appearance.locale].current}${star}${effortMark(level.effort)}</span> ${html(key.model.name)}</h2>
      <div class="te-comparison">${measures.map(([label, a, b, ability]) => {
      const scale = Math.max(a ?? 0, b ?? 0) * 1.1;
      const shown = a === null || scale <= 0 ? 0 : a / scale;
      return `<div><span>${label}</span><strong data-role="comparison-value">${result(a, b, ability)}</strong>
          ${bar(shown * 100, 12, b === null || scale <= 0 ? undefined : Math.max(0, Math.round(b / scale * 12) - 1))}</div>`;
    }).join('')}</div>
      <p>${c.text('compare')}${effortMark(current.effort)}${teModelWords[c.appearance.locale].comparisonBasis}</p>`;
}

export function moreModelsHTML(c: TE) {
  return `<h2>${c.text('moreModels')}</h2>${c.models.slice(3).map((entry, index) =>
      `<button type="button" data-act="extra:${index}">${html(entry.model.name)}</button>`).join('')}`;
}
