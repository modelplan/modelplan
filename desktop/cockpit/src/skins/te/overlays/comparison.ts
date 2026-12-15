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

export function compare(c: TE, key: ModelKey, markCurrent = false, hint = '') {
  const showing = c.preview && !c.holdingDial;
  const effort = showing ? c.preview : key.current;
  const target = key.ladder?.targets.find(target => target.effort === effort);
  const speed = target?.speedRatio ?? null;
  const measures = [
    [c.text('ability'), abilityChange(target?.abilityPercent), target?.abilityTarget, target?.abilityBaseline],
    [c.text('cost'), multiplier(target?.costRatio), target?.costTarget, target?.costCurrent],
    [c.text('speed'), multiplier(speed), speed, speed === null ? null : 1],
  ] as const;
  const words = teModelWords[c.appearance.locale];
  const star = markCurrent && !showing && effort === key.model.recommended ? '<i class="star">★</i>' : '';
  const badge = effort ? `<span class="te-badge">${showing ? teCommonWords[c.appearance.locale].previewBadge : words.current}${star}${effortMark(effort)}</span> ` : '';
  // D26 compare19: a preview says it only compares; at rest the page's own hint (turn the knob, Models again) stands there.
  const note = showing ? words.compareOnly : hint;
  const current = key.current ? effortMark(key.current) : '—';
  const nowStar = key.current && key.current === key.model.recommended ? '<i class="star">★</i>' : '';
  return `<h2 class="te-compare-head">${badge}<span class="te-compare-name">${html(key.model.name)}</span>${note ? `<small>${html(note)}</small>` : ''}</h2>
      <div class="te-comparison">${measures.map(([label, result, a, b], index) => {
      const scale = Math.max(a ?? 0, b ?? 0) * 1.1;
      const shown = a == null || scale <= 0 ? 0 : a / scale;
      const needle = b == null || scale <= 0 ? undefined : Math.max(0, Math.round(b / scale * 12) - 1);
      return `<div><span>${label}</span><strong data-role="comparison-value">${result}</strong>
          ${bar(shown * 100, 12, needle)}${needle === undefined ? '' : `<em data-role="comparison-now" data-now-left="${needle * 11 + 5}">${words.nowMark}${nowStar}${current}</em>`}
          <small>${key.current ? words.vs + current + ' · ' : ''}${words.captions[index]}</small></div>`;
    }).join('')}</div>`;
}

export function moreModelsHTML(c: TE) {
  return `<h2>${c.text('moreModels')}</h2>${c.models.slice(3).map((entry, index) =>
      `<button type="button" data-act="extra:${index}">${html(entry.model.name)}</button>`).join('')}`;
}
