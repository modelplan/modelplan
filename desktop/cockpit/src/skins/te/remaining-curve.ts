// SPDX-License-Identifier: MIT
import { pagesFor } from '../../display/pages.js';
import type { QuotaRow } from '../../display/quota.js';
import { teCurveWords, teRunsOutAt } from '../../strings/te/quota.js';
import { escapeHTML as html } from './label.js';
import type { TE } from './state.js';
import { tapeEventTime } from './tape.js';

const x = (percent: number) => (36 + 3.72 * percent).toFixed(2);
const y = (remaining: number) => (46 - .4 * remaining).toFixed(1);

export function remainingCurveHTML(c: TE, row: QuotaRow, now: number) {
  if (c.tapeOffset) return '';
  const choice = c.curveWindow?.row === row.id ? c.curveWindow : undefined;
  const curve = pagesFor(c.model).remainingCurve?.(row, now, choice?.id, choice?.cycle);
  if (!curve) return '';
  const locale = c.appearance.locale;
  const words = teCurveWords[locale];
  const { samples, end, runOut, unknown, rest } = curve;
  const first = samples[0], last = samples.at(-1)!;
  const reading = (sample: typeof first) => words.read(sample.remaining, tapeEventTime(locale, sample.at, now).text);
  const outlook = runOut ? teRunsOutAt(locale, tapeEventTime(locale, runOut, now, true)) :
    rest != null ? words.projected(Math.round(rest)) : '';
  const note = unknown ? words.gap(unknown) : curve.hasGap ? words.missed : '';
  const local = curve.activity && words.activity(curve.activity.length);
  const ended = curve.pastReset && words.ended(tapeEventTime(locale, curve.pastReset, now).text);
  const alt = [words.title, c.local(curve.label), ended, reading(first), first !== last && reading(last), note, outlook, local].filter(Boolean).join(' · ');
  const strip = curve.activity ? `<svg viewBox="0 0 412 7" aria-hidden="true" data-role="local-activity">
    <path stroke="var(--te-empty)" d="M36 3H${x(curve.now)}"/>
    <path stroke="var(--te-muted)" stroke-width="3" d="${curve.activity.map(h => `M${x(h.from)} 3H${x(h.to)}`).join('')}"/>
  </svg>` : '';
  const path = samples.map(p => `${p.move ? 'M' : 'L'}${x(p.x)} ${y(p.remaining)}`).join('');
  const dots = samples.filter((p, i) => p.move || !samples[i + 1] || samples[i + 1].move)
    .map(p => `<circle cx="${x(p.x)}" cy="${y(p.remaining)}" r="1.8"/>`).join('');
  const forecast = end ? `<g fill="none" stroke="currentColor">
    ${curve.joinForecast ? `<path stroke-dasharray="2 3" d="M${x(last.x)} ${y(last.remaining)}L${x(end.x)} ${y(end.remaining)}"/>` : ''}
    <circle cx="${x(end.x)}" cy="${y(end.remaining)}" r="2.4"/></g>` : '';
  const buttons = curve.windows.map(w => `<button type="button" data-act="quota-curve" data-window="${html(w.id)}"
    aria-pressed="${w.id === curve.id}" title="${html(c.local(w.label))}">${html(c.local(w.label))}</button>`).join('');
  const step = (at: number | undefined, label: string, arrow: string) => at === undefined ? '' :
    `<button type="button" data-act="quota-curve" data-window="${html(curve.id)}" data-cycle="${at}"
      aria-label="${label}" title="${label}">${arrow}</button>`;
  return `<div role="row" class="te-curve" data-cycle="${curve.pastReset ? 'past' : 'current'}"><div role="cell">
    <div class="te-curve-choice"><b>${words.title}</b>${buttons}
      ${step(curve.previous, words.previous, '‹')}${step(curve.next, words.next, '›')}</div>
    <svg viewBox="0 0 412 62" role="img" aria-label="${html(alt)}" fill="currentColor">
      <path fill="none" stroke="var(--te-empty)" d="M36 6V46H408M${x(curve.now)} 6V46"/>
      <g fill="var(--te-muted)"><text y="10">100%</text><text y="46">0%</text>
        <text x="36" y="59">${words.start}</text>
        ${ended ? '' : `<text x="${x(Math.max(13, Math.min(87, curve.now)))}" y="59" text-anchor="middle">${words.now}</text>`}
        <text x="408" y="59" text-anchor="end">${html(ended || words.reset)}</text></g>
      <path fill="none" stroke="currentColor" stroke-width="1.4" d="${path}"/>${dots}${forecast}
    </svg>
    ${strip}
    ${[local, outlook, note].filter(Boolean).map(s => `<div aria-hidden="true">${html(s)}</div>`).join('')}
  </div></div>`;
}
