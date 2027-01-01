// SPDX-License-Identifier: MIT
import type { CockpitRange } from '../../range.js';
import { HOUR } from '../../display/events.js';
import { projectTape, type TapeDisplay } from '../../display/tape.js';
import { escapeHTML, nameHTML } from './label.js';
export { escapeHTML } from './label.js';
export { HOUR, nextUnblockedReset, projectedRemaining, tapeSpan } from '../../display/events.js';
export { tapeEventTime, tapePlateTime, tapeNoteText, readEmpty, type TapeNote, type TapeView } from '../../display/tape.js';

const DAY = 24 * HOUR;
export const tapeStep = (range: CockpitRange) => range === 'today' ? HOUR : range === '7d' ? 3 * HOUR : DAY;

export function tapeHTML(...args: Parameters<typeof projectTape>) {
  return renderTape(projectTape(...args));
}

function monthHTML(month: NonNullable<TapeDisplay['tracks'][number]['monthly']>, now: number, span: number) {
  const length = 338;
  const x = (at: number) => +(Math.max(0, Math.min(1, (at - now) / span)) * length).toFixed(1);
  const bands = month.bands.map(({ from, to, kind, tip }) => {
    const a = x(from), b = x(to);
    if (kind === 'available' || kind === 'metered') {
      return `<rect class="te-tape-${kind}" x="${a}" y="${kind === 'metered' ? 2 : 0}" width="${(b - a).toFixed(1)}"
        height="${kind === 'metered' ? 3 : 7}" data-tip="${escapeHTML(tip)}"/>`;
    }
    const inset = Math.min(.5, (b - a) / 4);
    return `<rect class="te-tape-unavailable" x="${+(a + inset).toFixed(1)}" y="3" width="${(b - a - 2 * inset).toFixed(1)}"
      height="1"${kind === 'forecast' ? ' stroke-dasharray="1 2" data-estimate="true"' : ''} pointer-events="all" data-tip="${escapeHTML(tip)}"/>`;
  }).join('');
  const pins = month.resets.map(({ at, measured, tip }) => `<line class="te-tape-reset" x1="${x(at)}" x2="${x(at)}" y1="8" y2="10.5"
      data-measured="${measured}" data-tip="${escapeHTML(tip)}"${measured ? ` data-tape-event="${at}"` : ''}/>`).join('');
  return `<svg class="te-month-track" viewBox="0 0 ${length} 7" preserveAspectRatio="none" aria-hidden="true">${bands}${pins}</svg>`;
}

export function renderTape(view: TapeDisplay) {
  if (!view.tracks.length) return '';
  const x = (at: number) => (Math.max(0, Math.min(1, (at - view.now) / view.span)) * 100).toFixed(3) + '%';
  const ticks = view.ticks.map(({ time, text, edge, phase }) =>
    `<span data-role="tape-day"${phase ? ` data-tick="${phase}"` : ''}${edge ? ' data-tick-start' : ''} data-tape-left="${x(time)}">${escapeHTML(text)}</span>`).join('');
  const lanes = view.tracks.map(({ label, plain, tag, spoken, missingRules, failure, items, monthly, marks }) => {
    const laneName = tag
      ? `<span class="te-name" data-tape-plan title="${escapeHTML(label)}"><span class="te-name">${escapeHTML(plain)}</span><span class="te-name"> ${escapeHTML(tag)}</span></span>`
      : nameHTML(label);
    const bands = items.map(({ kind, title, from, to }) =>
      `<span class="te-tape-${kind}" data-tip="${escapeHTML(title)}"${kind === 'peak' ? ` title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}"` : ''} data-tape-left="${x(from)}"${
        to === undefined ? (kind === 'reset' ? ` data-tape-event="${from}"` : '') :
          ` data-tape-right="${100 - parseFloat(x(to))}%"`}></span>`).join('');
    const diamond = view.range === '30d' ? '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1l5 5-5 5-5-5z"/></svg>' : '';
    const events = marks.map(({ at, confirmed, detail, note, below, inset }) =>
      `<button type="button" class="te-tape-announced" data-confirmed="${confirmed}" data-act="tape-note" data-tip="${escapeHTML(detail)}" data-note="${escapeHTML(JSON.stringify(note))}"
        aria-label="${escapeHTML(detail)}" data-tape-left="${inset ? '8px' : x(at)}" data-tape-event="${at}"${below ? ' data-below' : ''}>${diamond}</button>`).join('');
    const track = failure ? `<span class="te-tape-unread" data-tip="${escapeHTML(failure.tip)}">${escapeHTML(failure.text)}</span>` :
      (monthly ? monthHTML(monthly, view.now, view.span) : '') + bands + events;
    return `<div class="te-tape-lane" data-role="tape-lane" role="group" aria-label="${escapeHTML(spoken)}"${missingRules ? ` title="${escapeHTML(spoken)}" data-tip="${escapeHTML(spoken)}"` : ''}>${laneName}
      <div class="te-tape-track">${track}</div></div>`;
  }).join('');
  return `<div class="te-time" data-role="quota-tape" data-range="${view.range}"${view.strip ? ' data-strip' : ''} data-lanes="${view.tracks.length}" tabindex="0" role="group" aria-label="${view.label}">
    <div class="te-tape-days">${ticks}</div>${lanes}${
    view.note ? `<p class="te-tape-peaks-note" data-role="te-peak-note" title="${escapeHTML(view.note)}">${escapeHTML(view.note)}</p>` : ''}
    <div class="te-tape-overlay"><i class="te-tape-now" data-tip="${view.nowLabel}"></i>
    ${view.plate ? `<span class="te-tape-plate te-tape-ruler-plate" aria-hidden="true">${escapeHTML(view.plate)}${view.more ? '<i class="te-tape-more">›</i>' : ''}</span>` : ''}
    <i class="te-tape-cursor" data-role="tape-handle" hidden></i><output class="te-tape-tip" role="tooltip" hidden></output><output class="te-tape-help" hidden></output></div></div>`;
}
