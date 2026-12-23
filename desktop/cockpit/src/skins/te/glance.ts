// SPDX-License-Identifier: MIT
import { nameHTML } from './label.js';
import { effectiveAt } from '../../calendar-data.js';
import { estCostText } from '../../prototype-cost.js';
import { withoutConfirmedAnnouncements } from '../../reset-events.js';
import type { WireResetEvent } from '../../../generated/wire.js';
import { teGlanceConclusion, teQuotaWords, teShortWindow, teWindowWord } from '../../strings/te/quota.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { icon, writeKey } from './controls.js';
import { rowBrand } from './page.js';
import { value } from './pages/quota.js';
import { displayedWindow, hasRetainedQuota, PAGE_SIZE, planWide, readingCurrent, returnsWithinQuota } from './quota.js';
import type { QuotaRow, QuotaWindow } from './quota.js';
import type { TE } from './state.js';
import { escapeHTML as html, HOUR, nextUnblockedReset, tapeEventTime, tapeHTML, tapeSpan } from './tape.js';
import { usageNumber, type QuotaUsage } from './usage-data.js';

/** Glance's window column (prototype compactSVG): 5h / 7d / 30d, 5时 / 周 / 30天; never truncated. */
export function shortWindow(c: TE, window: QuotaWindow): string {
  return teShortWindow(c.appearance.locale, window.wire.durationSeconds) ?? c.local(window.wire.label);
}

export function paintExpand(c: TE) {
  const expand = c.get('te-expand');
  // The compact key uses a leading window mark and the short destination name when the Deck already exists.
  writeKey(expand, icon(c.offersDeck ? 7 : 8) + c.text(c.offersDeck ? 'toDeck' : 'expand'));
  expand.setAttribute('aria-label', c.text(c.offersDeck ? 'toDeckLabel' : 'expandLabel'));
}

export function glanceRowHTML(c: TE, row: QuotaRow, summary: string, now: number, usage: QuotaUsage | undefined) {
  // Glance (Codex review #1716): its one reading comes from all plan-wide windows, not the Deck's lossy column slots,
  // so a model-scoped window never stands in for the plan. A full window is never the limiting one; then the first
  // plan-wide window with a reading is shown.
  const planWindows = row.windows.filter(planWide);
  const shown = displayedWindow(row) ?? planWindows.find(window => window.remaining !== null) ?? planWindows[0];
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
export type QuotaEvent = { row: QuotaRow; at: number; kind: EventKind; window?: QuotaWindow; dateOnly?: boolean };

const eventPriority = ({ kind }: QuotaEvent) => kind === 'announced' ? 2 : kind === 'forecast' ? 1 : 0;

export function firstQuotaEvent(ordered: readonly QuotaEvent[]) {
  const first = ordered[0];
  if (!first) return undefined;
  return ordered.find(event => event.at - first.at <= HOUR / 4 && eventPriority(event) === 0) ??
    ordered.find(event => event.at - first.at <= HOUR / 4 && eventPriority(event) === 1) ?? first;
}

export const tapeEventMark = (kind: EventKind) => kind === 'forecast' ? '····' : kind === 'announced' ? '◇' : kind === 'confirmed' ? '◆' : '│';
export const isTapeEstimate = (event: QuotaEvent) => eventPriority(event) !== 0;

function appliesReset(event: WireResetEvent, row: QuotaRow, now: number) {
  return event.kind !== 'reset_credit' && event.rowId === row.row.id && Date.parse(event.expiresAt) > now &&
    !!row.account && (!event.planIds?.length || event.planIds.includes(row.account.plan.id));
}

export function glanceResetDeadline(c: TE) {
  const now = c.model?.now;
  if (now === undefined) return Infinity;
  const times = withoutConfirmedAnnouncements(c.model?.data.details?.resetEvents ?? []).flatMap(event => {
    if (!c.rows.some(row => readingCurrent(row) && appliesReset(event, row, now))) return [];
    const at = effectiveAt(event.schedule);
    return at === null ? [] : [at, Date.parse(event.expiresAt)].filter(time => time > now);
  });
  return Math.min(...times, Infinity);
}

const GLANCE_TAPE_RANGE = '7d';

export function quotaEvents(c: TE, scope: readonly QuotaRow[], now: number) {
  const end = now + tapeSpan('30d');
  const events: QuotaEvent[] = [];
  const add = (row: QuotaRow, at: number, kind: EventKind, window?: QuotaWindow, dateOnly?: boolean) => {
    if (at > now && at <= end) events.push({ row, at, kind, window, dateOnly });
  };
  const resetEvents = withoutConfirmedAnnouncements(c.model?.data.details?.resetEvents ?? []);
  let allBlocked = scope.length > 0;
  for (const row of scope) {
    const windows = row.windows.filter(window => planWide(window) && window.remaining !== null && !window.stale);
    if (!readingCurrent(row) || !row.account) { allBlocked = false; continue; }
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
    const returns = returnsWithinQuota(row, now);
    for (const window of windows) {
      if (!blocked.length && window.runOut !== null) add(row, window.runOut, 'forecast', window);
      const overage = window.remaining === 0 && window.reset === returns;
      const long = (window.wire.durationSeconds ?? 0) >= 24 * HOUR / 1000;
      if (c.glance || overage || long || window.runOut !== null) {
        if (blocked.includes(window) && events.some(event => event.row === row && event.at === window.reset && event.kind === 'restore')) continue;
        add(row, window.reset, overage ? 'overage' : 'reset', window);
      }
    }
    for (const event of resetEvents) {
      if (!appliesReset(event, row, now)) continue;
      const at = effectiveAt(event.schedule);
      if (at !== null) add(row, at, event.status === 'confirmed' ? 'confirmed' : 'announced', undefined, event.schedule?.precision === 'date');
    }
  }
  return { ordered: events.sort((a, b) => a.at - b.at), allBlocked };
}

function nextEventLine(c: TE, rows: readonly QuotaRow[], selected: QuotaRow | undefined, now: number) {
  const locale = c.appearance.locale, words = teGlanceConclusion[locale];
  const scope = selected ? [selected] : rows;
  if (scope.length && scope.every(row => row.failed)) return html(hasRetainedQuota(scope) ? teQuotaWords[locale].failedAll : c.text('cannotRead'));
  const { ordered, allBlocked } = quotaEvents(c, scope, now);
  const stamp = (event: QuotaEvent) => tapeEventTime(locale, event.at, now, event.kind === 'forecast', event.dateOnly).text;
  if (allBlocked) {
    const restore = ordered.find(event => event.kind === 'restore');
    return restore ? nameHTML(words.earliest(c.local(restore.row.row.name), stamp(restore))) : html(words.unavailable);
  }
  const upcoming = ordered.filter(item => item.at <= now + tapeSpan(GLANCE_TAPE_RANGE));
  const event = upcoming.find(item => item.kind === 'forecast') ??
    upcoming.find(item => item.kind === 'restore' || item.kind === 'overage') ??
    firstQuotaEvent(upcoming.filter(item => item.kind === 'announced' || item.kind === 'confirmed'));
  if (!event) return html(words.healthy);
  const time = stamp(event), window = event.window ? teWindowWord(locale, event.window.wire) : '';
  const page = Math.floor(rows.indexOf(event.row) / PAGE_SIZE);
  const pageNote = !selected && page !== c.page ? words.page(page + 1) : '';
  const kind = event.kind;
  const windowEvent = kind === 'forecast' || kind === 'reset';
  const statement = windowEvent ? words[kind](window, time) : words[kind](time);
  const detail = statement + pageNote;
  // Spec section 5: the verb and time stay whole. A forecast gives up its pace bracket before it gives up which quota
  // runs out, then the quota name; a pay-as-you-go return gives up its bracket. An announced or confirmed reset never
  // gives up its status: the bracket is set small, and only "announced" or "extra" may go. The name is shortened last
  // (CSS), and the full sentence stays in the title and the accessible name.
  const unbracketed = (text: string) => text.replace(/ ?[（(][^（()）]*[）)]$/, '');
  const main = unbracketed(statement), bracket = statement.slice(main.length);
  const status = kind === 'announced' || kind === 'confirmed';
  const forms = status ? [['data-full', main], ['data-bare', unbracketed(words[`${kind}Short`](time))]] :
    (kind === 'forecast' ? [['data-compact', main], ['data-bare', unbracketed(words.forecast('', time))]] :
      kind === 'overage' ? [['data-bare', main]] : []).map(([attr, text]) => [attr, text + pageNote]);
  const short = forms.map(([attr, text]) => ` ${attr}="${html(text)}"`).join('');
  const markup = status ? `${html(main)}<small>${html(bracket)}</small>${html(pageNote)}` : html(detail);
  const name = selected ? '' : c.local(event.row.row.name);
  const mark = tapeEventMark(event.kind);
  return `<i aria-hidden="true">${mark}</i>${name ? nameHTML(name, 'b') + ' ' : ''}<span data-estimate="${isTapeEstimate(event)}"${short && `${short} title="${html(detail)}"`}>${markup}</span>`;
}

/** D757: the compact screen has one next event and a read-only strip for the open bank. */
export function glanceConclusion(c: TE, selected: QuotaRow | undefined, visible: QuotaRow[], now: number) {
  const heading = `<h2 data-role="glance-conclusion" class="te-glance-conclusion">${nextEventLine(c, c.rows, selected, now)}</h2>`;
  return heading + (c.model ? tapeHTML(c.model.data, visible, selected, now, GLANCE_TAPE_RANGE, c.appearance.locale,
    c.local, undefined, row => rowBrand(c, row)) : '');
}

export function fitGlanceConclusion(lower: HTMLElement) {
  const line = lower.querySelector<HTMLElement>('[data-role=glance-conclusion]');
  const detail = line?.querySelector<HTMLElement>('[data-compact],[data-bare]');
  if (!line || !detail) return;
  // Where the status bracket has its own element, only the words before it are exchanged.
  const words = detail.querySelector('small') ? detail.firstChild! : detail;
  const full = detail.dataset.full ?? detail.title;
  words.textContent = full;
  line.removeAttribute('aria-label');
  const name = line.querySelector('b');
  for (const shorter of [detail.dataset.compact, detail.dataset.bare]) {
    if (shorter && (line.scrollWidth > line.clientWidth || (name && name.scrollWidth > name.clientWidth))) words.textContent = shorter;
  }
  if (words.textContent !== full) line.setAttribute('aria-label', [name?.textContent, detail.title].filter(Boolean).join(' '));
}
