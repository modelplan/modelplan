// SPDX-License-Identifier: MIT
import { teEdgeWords, teTapeWeekdayWidth, teTapeWords } from '../../strings/te/quota.js';
import { effectiveAt } from '../../calendar-data.js';
import { withoutConfirmedAnnouncements } from '../../reset-events.js';
import type { CockpitRange } from '../../range.js';
import type { WireCockpitData, WireText } from '../../../generated/wire.js';
import { planWide, type QuotaRow, type QuotaWindow } from './quota.js';

export const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const tapeSpan = (range: CockpitRange) => range === 'today' ? DAY : range === '7d' ? 7 * DAY : 30 * DAY;
export const tapeStep = (range: CockpitRange) => range === 'today' ? HOUR : range === '7d' ? 3 * HOUR : DAY;
export const escapeHTML = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

function unavailable(window: QuotaWindow, at: number): boolean {
  return !window.full && (!Number.isFinite(window.reset) || at < window.reset) && (window.remaining === 0 || (window.runOut !== null && at >= window.runOut));
}

export function projectedRemaining(window: QuotaWindow, at: number, now: number): number | null {
  if (window.remaining === null || at <= now) return window.remaining;
  if (window.reset > now && at >= window.reset) return 100;
  if (window.runOut !== null) return Math.max(0, window.remaining * (window.runOut - at) / (window.runOut - now));
  return window.remaining;
}

export function tapeHTML(data: WireCockpitData, rows: QuotaRow[], selected: QuotaRow | undefined, now: number,
    range: CockpitRange, locale: 'en' | 'zh-CN', local: (name: WireText) => string,
    gap?: { row: QuotaRow; window: QuotaWindow }) {
  const review = (key: keyof typeof teTapeWords.en) => teTapeWords[locale][key];
  const span = tapeSpan(range), end = now + span;
  const x = (at: number) => (Math.max(0, Math.min(1, (at - now) / span)) * 100).toFixed(3) + '%';
  const stamp = (at: number) => new Date(at).toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const tick = (at: number) => `<span data-role="tape-day" data-tape-left="${x(at)}">${escapeHTML(new Date(at)
    .toLocaleDateString(locale, range === '30d' ? { month: 'numeric', day: 'numeric' } :
      { weekday: teTapeWeekdayWidth[locale] }))}</span>`;
  const firstTick = new Date(now);
  // D24 bandHeader19 labels the middle of each following local day.
  firstTick.setHours(range === '7d' ? 36 : 24, 0, 0, 0);
  const ticks = [`<span data-role="tape-day" data-tape-left="0%">${range === 'today' ? review("today") :
    range === '7d' ? review("sevenDays") : review("thirtyDays")}</span>`];
  if (range === 'today') {
    for (let i = 1; i < 4; i++) ticks.push(`<span data-role="tape-day" data-tape-left="${25 * i}%">${escapeHTML(new Date(now + i * 6 * HOUR)
      .toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false }))}</span>`);
  } else {
    for (const date = firstTick; date.getTime() < end; date.setDate(date.getDate() + (range === '7d' ? 1 : 5))) ticks.push(tick(date.getTime()));
  }
  const item = (kind: string, title: string, from: number, to?: number) =>
    `<span class="te-tape-${kind}" data-tip="${escapeHTML(title)}" data-tape-left="${x(from)}"${to === undefined ? '' : ` data-tape-right="${100 - parseFloat(x(to))}%"`}></span>`;
  const announcements = withoutConfirmedAnnouncements(data.details?.resetEvents ?? []);
  const lanes = (selected ? selected.windows.map(window => ({ row: selected, label: local(window.wire.label), windows: [window] })) :
    rows.map(row => ({ row, label: local(row.row.name), windows: row.windows.filter(planWide) })));
  const html = lanes.map(({ row, label, windows }, index) => {
    const usable = !row.failed && !row.consent && windows.some(window => window.remaining !== null);
    const metered = !row.failed && !row.consent && row.account?.kind === 'api' && (row.account.credits?.balance ?? 0) > 0;
    const changes = [now, end, ...windows.flatMap(window => [window.reset, window.runOut ?? NaN])
      .filter(at => at > now && at < end)].sort((a, b) => a - b);
    const bands = changes.slice(0, -1).map((start, at) => {
      const stop = changes[at + 1];
      if (start === stop) return '';
      const available = metered || usable && !windows.some(window => window.remaining !== null && unavailable(window, start));
      const hint = available ? review("tapeAvailable") : usable ? review("tapeUnavailable") :
        review("tapeNoReading");
      return item(available ? 'available' : 'unavailable', label + ' · ' + hint, start, stop);
    }).join('');
    const resets = usable ? [...new Set(windows.filter(window => window.remaining !== null).map(window => window.reset))]
      .filter(at => at > now && at < end).map(at => item('reset', label + ' · ' + review("tapeRecovery") + ' ' + stamp(at), at)).join('') : '';
    const peaks = !row.account || row.consent ? '' : (data.details?.peaks ?? []).filter(peak => peak.rowId === row.row.id && peak.status === 'confirmed')
      .map(peak => [Date.parse(peak.startsAt), peak.endsAt ? Date.parse(peak.endsAt) : end])
      .filter(([from, to]) => from < end && to > now && from < to)
      .map(([from, to]) => item('peak', label + ' · ' + review("tapePeak") + ' ' + stamp(from), from, to)).join('');
    const marks = !row.account || row.consent || row.account.kind === 'api' || selected && index > 0 ? '' :
      announcements.filter(event => event.rowId === row.row.id && Date.parse(event.expiresAt) > now &&
        (!event.planIds?.length || event.planIds.includes(row.account!.plan.id))).flatMap(event => {
        const at = effectiveAt(event.schedule);
        if (at === null || at < now || at > end) return [];
        const official = event.source.links?.find(link => link.type === 'official')?.url;
        const source = event.confirmedAtBasis === 'observed' ? review("tapeObserved") : official ? review("tapeOfficial") : review("tapePublication");
        const detail = label + ' · ' + stamp(at) + ' · ' + review("tapeReset") + ' · ' + source + (official ? ' · ' + official : '');
        return `<button type="button" class="te-tape-announced" data-act="tape-note" data-tip="${escapeHTML(detail)}"
          aria-label="${escapeHTML(detail)}" data-tape-left="${x(at)}"></button>`;
      }).join('');
    const gapBand = gap?.row === row && (!selected || windows.includes(gap.window)) ?
      item('gap', label + ' · ' + teEdgeWords[locale].gap, now, gap.window.reset) : '';
    return `<div class="te-tape-lane" data-role="tape-lane"><span>${escapeHTML(label)}</span>
      <div class="te-tape-track">${bands}${peaks}${gapBand}${resets}${marks}</div></div>`;
  }).join('');
  if (!html) return '';
  return `<div class="te-time" data-role="quota-tape" tabindex="0" role="group" aria-label="${review("tapeLabel")}">
    <div class="te-tape-days">${ticks.join('')}</div>${html}
    <div class="te-tape-overlay"><i class="te-tape-now" data-tip="${review("now")}"></i>
    <i class="te-tape-cursor" data-role="tape-handle" hidden></i><output class="te-tape-tip" role="tooltip" hidden></output></div></div>`;
}
