// SPDX-License-Identifier: MIT
import { effectiveAt } from '../../calendar-data.js';
import { estCostText } from '../../prototype-cost.js';
import { withoutConfirmedAnnouncements } from '../../reset-events.js';
import type { WireResetEvent } from '../../../generated/wire.js';
import { teGlanceConclusion, teGlanceMonthWidth, teQuotaWords, teShortWindow, teTapeWeekdayWidth, teTapeWords } from '../../strings/te/quota.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { icon } from './controls.js';
import { rowBrand } from './page.js';
import { value } from './pages/quota.js';
import { glanceReadingCurrent, limiting, PAGE_SIZE, planWide } from './quota.js';
import type { QuotaRow, QuotaWindow } from './quota.js';
import type { TE } from './state.js';
import { escapeHTML as html, HOUR, nextUnblockedReset, tapeHTML, tapeSpan } from './tape.js';
import { usageNumber, type QuotaUsage } from './usage-data.js';

/** Glance's window column (prototype compactSVG): 5h / 7d / 30d, 5时 / 周 / 30天; never truncated. */
export function shortWindow(c: TE, window: QuotaWindow): string {
  return teShortWindow(c.appearance.locale, window.wire.durationSeconds) ?? c.local(window.wire.label);
}

export function paintExpand(c: TE) {
  const expand = c.get('te-expand');
  const outward = '<svg width="9" height="9" viewBox="0 0 9 9" fill="none" stroke="currentColor" aria-hidden="true"><path d="M2 7l5-5M3.5 2H7v3.5"/></svg>';
  expand.innerHTML = c.offersDeck ? icon(7) + c.text('toDeck') : c.text('expand') + outward;
  expand.setAttribute('aria-label', c.offersDeck ? c.text('toDeck') + ' (⌘↩)' : c.text('expandLabel'));
}

export function glanceRowHTML(c: TE, row: QuotaRow, summary: string, now: number, usage: QuotaUsage | undefined) {
  // Glance (Codex review #1716): its one reading comes from all plan-wide windows, not the Deck's lossy column slots,
  // so a model-scoped window never stands in for the plan. A full window is never the limiting one; then the first
  // plan-wide window with a reading is shown.
  const planWindows = row.windows.filter(planWide);
  const shown = limiting(planWindows) ?? planWindows.find(window => window.remaining !== null) ?? planWindows[0];
  const words = teUsageWords[c.appearance.locale];
  const [amount, unit] = usage ? usageNumber(usage.tokens) : ['', ''];
  const estimate = usage?.usd != null ? estCostText(usage.usd) : null;
  const volume = usage ? `<b>${amount}</b><small> ${unit}</small>` : `<small>${words.noRecord}</small>`;
  return `<div class="te-glance-row${row.stale ? ' stale' : ''}" role="row"><div role="cell">
    <button type="button" class="te-glance-row-target" data-role="glance-row-open" data-act="glance-open" data-member="${html(row.id)}">
      ${row.workingUntil ? '<i class="te-glance-run-dot" aria-hidden="true"></i>' : ''}${summary}
      ${value(c, shown, row, now, false, true, shown ? shortWindow(c, shown) : '')}
      <span class="te-glance-usage" data-role="glance-usage"><span>${volume}</span>${estimate ? `<small class="te-glance-cost">${html(estimate)}</small>` : ''}</span>
    </button></div></div>`;
}

type EventKind = 'restore' | 'overage' | 'forecast' | 'reset' | 'announced' | 'confirmed';
type QuotaEvent = { row: QuotaRow; at: number; kind: EventKind; window?: QuotaWindow };

function appliesReset(event: WireResetEvent, row: QuotaRow, now: number) {
  return event.kind !== 'reset_credit' && event.rowId === row.row.id && Date.parse(event.expiresAt) > now &&
    !!row.account && (!event.planIds?.length || event.planIds.includes(row.account.plan.id));
}

export function glanceResetDeadline(c: TE) {
  const now = c.model?.now;
  if (now === undefined) return Infinity;
  const times = withoutConfirmedAnnouncements(c.model?.data.details?.resetEvents ?? []).flatMap(event => {
    if (!c.rows.some(row => glanceReadingCurrent(row, now) && appliesReset(event, row, now))) return [];
    const at = effectiveAt(event.schedule);
    return at === null ? [] : [at, Date.parse(event.expiresAt)].filter(time => time > now);
  });
  return Math.min(...times, Infinity);
}

function nextEventLine(c: TE, rows: readonly QuotaRow[], selected: QuotaRow | undefined, now: number) {
  const locale = c.appearance.locale, words = teGlanceConclusion[locale], end = now + tapeSpan('30d');
  const scope = selected ? [selected] : rows;
  if (scope.every(row => row.failed)) return html(teQuotaWords[locale].failedAll);
  const events: QuotaEvent[] = [];
  const add = (row: QuotaRow, at: number, kind: EventKind, window?: QuotaWindow) => {
    if (at > now && at <= end) events.push({ row, at, kind, window });
  };
  const resetEvents = withoutConfirmedAnnouncements(c.model?.data.details?.resetEvents ?? []);
  let allBlocked = scope.length > 0;
  for (const row of scope) {
    const windows = row.windows.filter(window => planWide(window) && window.remaining !== null);
    if (!glanceReadingCurrent(row, now) || !row.account) { allBlocked = false; continue; }
    if (row.account.kind === 'api') {
      allBlocked &&= row.account.credits?.balance === 0;
      continue;
    }
    const blocked = windows.filter(window => !window.full && window.remaining === 0);
    allBlocked &&= blocked.length > 0;
    if (blocked.length && blocked.every(window => window.reset > now)) {
      const restoreAt = nextUnblockedReset(windows, now);
      if (restoreAt !== undefined) add(row, restoreAt, 'restore');
    }
    const forecastWindow = blocked.length ? undefined : limiting(windows);
    const runOut = forecastWindow?.runOut;
    if (runOut != null) add(row, runOut, 'forecast', forecastWindow);
    for (const window of windows) {
      if (window.full && window.remaining === 0 && !blocked.length) add(row, window.reset, 'overage', window);
      else if ((window === forecastWindow && runOut != null) || (window.wire.durationSeconds ?? 0) >= 7 * 86_400) {
        add(row, window.reset, 'reset', window);
      }
    }
    for (const event of resetEvents) {
      if (!appliesReset(event, row, now)) continue;
      const at = effectiveAt(event.schedule);
      if (at !== null) add(row, at, event.status === 'confirmed' ? 'confirmed' : 'announced');
    }
  }
  const stamp = (event: QuotaEvent) => {
    const at = event.kind === 'forecast' ? Math.floor(event.at / (HOUR / 4)) * (HOUR / 4) : event.at;
    const date = new Date(at), today = new Date(now);
    const clock = c.shortTime(at);
    if (date.toDateString() === today.toDateString()) return clock;
    const day = date.toLocaleDateString(locale, at - now < 6 * 24 * HOUR ? { weekday: teTapeWeekdayWidth[locale] } :
      { month: teGlanceMonthWidth[locale], day: 'numeric' });
    return day + ' ' + clock;
  };
  const ordered = events.sort((a, b) => a.at - b.at);
  if (allBlocked) {
    const restore = ordered.find(event => event.kind === 'restore');
    return html(restore ? words.earliest(c.local(restore.row.row.name), stamp(restore)) : words.unavailable);
  }
  if (!ordered.length) {
    return html(words.none(teTapeWords[locale][c.range === 'today' ? 'today' : c.range === '7d' ? 'sevenDays' : 'thirtyDays'], c.range === 'today'));
  }
  const priority = (event: QuotaEvent) => event.kind === 'announced' ? 2 : event.kind === 'forecast' ? 1 : 0;
  const event = ordered.filter(candidate => candidate.at - ordered[0].at <= HOUR / 4)
    .sort((a, b) => priority(a) - priority(b))[0];
  const time = stamp(event), window = event.window ? c.local(event.window.wire.label) : '';
  const page = Math.floor(rows.indexOf(event.row) / PAGE_SIZE);
  const pageNote = !selected && page !== c.page ? words.page(page + 1) : '';
  const kind = event.kind;
  const windowEvent = kind === 'forecast' || kind === 'reset';
  const detail = (windowEvent ? words[kind](window, time) : words[kind](time)) + pageNote;
  const short = windowEvent ? ` data-compact="${html(words[kind]('', time) + pageNote)}" title="${html(detail)}"` : '';
  const name = selected ? '' : c.local(event.row.row.name) + ' ';
  const mark = event.kind === 'forecast' ? '····' : event.kind === 'announced' ? '◇' : event.kind === 'confirmed' ? '◆' : '│';
  return `<i aria-hidden="true">${mark}</i><b>${html(name)}</b><span data-estimate="${priority(event) > 0}"${short}>${html(detail)}</span>`;
}

/** D757: the compact screen has one next event and a read-only strip for the open bank. */
export function glanceConclusion(c: TE, selected: QuotaRow | undefined, visible: QuotaRow[], now: number) {
  const heading = `<h2 data-role="glance-conclusion" class="te-glance-conclusion">${nextEventLine(c, c.rows, selected, now)}</h2>`;
  return heading + (c.model ? tapeHTML(c.model.data, visible, selected, now, c.range, c.appearance.locale,
    c.local, undefined, row => rowBrand(c, row)) : '');
}

export function fitGlanceConclusion(lower: HTMLElement) {
  const line = lower.querySelector<HTMLElement>('[data-role=glance-conclusion]');
  const detail = line?.querySelector<HTMLElement>('[data-compact]');
  if (!line || !detail) return;
  detail.textContent = detail.title;
  const name = line.querySelector('b');
  if (line.scrollWidth > line.clientWidth || (name && name.scrollWidth > name.clientWidth)) {
    detail.textContent = detail.dataset.compact!;
  }
}
