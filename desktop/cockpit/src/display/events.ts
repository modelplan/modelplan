// SPDX-License-Identifier: MIT
import { effectiveAt, resetDate } from '../calendar-data.js';
import { arrivalTime, matchesReset, withoutConfirmedAnnouncements } from '../reset-events.js';
import type { WireCockpitDetails, WireText } from '../../generated/wire.js';
import type { CockpitRange } from '../range.js';
import { headlineOf, lastReadFailed, onlyMcpCount, planWide, readingCurrent, returnsWithinQuota, type QuotaRow, type QuotaWindow } from './quota.js';
import { usageOnly } from './quota.js';

export const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const tapeSpan = (range: CockpitRange) => range === 'today' ? DAY : range === '7d' ? 7 * DAY : 30 * DAY;
export type TapeLabel = WireText;

const recovery = (window: QuotaWindow, now: number) => window.reset > now ? window.reset : Infinity;

export function effectiveReset(window: QuotaWindow, now: number, earlyReset: number) {
  const reset = recovery(window, now);
  return window.wire.role === 'weekly' || window.wire.role === 'monthly' ? Math.min(reset, earlyReset) : reset;
}

export function unavailable(window: QuotaWindow, at: number, now: number, earlyReset = Infinity): boolean {
  return !window.full && at < effectiveReset(window, now, earlyReset) && (window.remaining === 0 || (window.runOut !== null && at >= window.runOut));
}

export function nextUnblockedReset(windows: readonly QuotaWindow[], now: number): number | undefined {
  // Availability can resume only at a reset. Check each candidate against the same outages the strip draws.
  return windows.map(window => window.reset).filter(reset => reset > now).sort((a, b) => a - b)
    .find(reset => !windows.some(window => unavailable(window, reset, now)));
}

export function projectedRemaining(window: QuotaWindow, at: number, now: number): number | null {
  if (window.remaining === null || at <= now) return window.remaining;
  if (window.reset > now && at >= window.reset) return 100;
  if (window.runOut !== null) return Math.max(0, window.remaining * (window.runOut - at) / (window.runOut - now));
  return window.remaining;
}

type Candidate = NonNullable<QuotaRow['eventCandidates']>[number];
export type EventKind = Candidate['kind'];
export type QuotaEvent = { row: QuotaRow; at: number; kind: EventKind; window?: QuotaWindow; dateOnly?: boolean;
  priority?: number; status?: Candidate['status'] };

const eventPriority = ({ kind, priority }: QuotaEvent) => priority ?? (kind === 'announced' ? 2 : kind === 'forecast' ? 1 : 0);

export function firstQuotaEvent(ordered: readonly QuotaEvent[]) {
  const first = ordered[0];
  if (!first) return undefined;
  return ordered.find(event => event.at - first.at <= HOUR / 4 && eventPriority(event) === 0) ??
    ordered.find(event => event.at - first.at <= HOUR / 4 && eventPriority(event) === 1) ?? first;
}

export const isTapeEstimate = (event: QuotaEvent) => event.status ? event.status !== 'confirmed' : eventPriority(event) !== 0;

type EventSource = { readonly details?: Pick<WireCockpitDetails, 'resetEvents' | 'peaks'> | null };

/** Resolve the publication once. The strip and its navigation must use the same instant and plan scope. */
export function tapeInputs(data: EventSource) {
  const events = withoutConfirmedAnnouncements(data.details?.resetEvents ?? []);
  const confirmed = events.filter(event => event.status === 'confirmed' && event.kind !== 'reset_credit');
  const notices = events.flatMap(event => {
    const date = resetDate(event);
    const at = date?.at ?? effectiveAt(event.schedule);
    if (at === null) return [];
    const official = event.source.links?.find(link => link.type === 'official')?.url;
    const arrived = event.kind === 'reset_credit' ? [] : (event.arrivals ?? [])
      .filter(answer => answer.state === 'arrived').map(answer => answer.subscriptionRef);
    return [{ at, rowId: event.rowId, plans: event.planIds, arrived, expires: Date.parse(event.expiresAt),
      confirmed: event.status === 'confirmed', credit: event.kind === 'reset_credit',
      dateOnly: event.schedule?.precision === 'date', dateEnd: date?.end,
      official, observed: event.confirmedAtBasis === 'observed',
      early: event.status === 'announced' && event.kind === 'direct_reset' && event.schedule?.precision === 'deadline' }];
  });
  const peaks = (data.details?.peaks ?? []).map(({ rowId, startsAt, endsAt, status }) => ({ rowId, startsAt, endsAt, status }));
  return { notices, peaks, confirmed } as const;
}

/** A past confirmation belongs on the conclusion line, outside the forward tape. */
export function confirmedReset(inputs: TapeInputs, rows: readonly QuotaRow[], now: number) {
  let latest = -Infinity;
  let result: { row: QuotaRow; at: number | null } | undefined;
  for (const event of inputs.confirmed) {
    const phase = Date.parse(event.confirmedAt ?? event.publishedAt);
    if (!(phase <= now && phase > latest && Date.parse(event.expiresAt) > now)) continue;
    for (const row of rows) {
      if (!row.account || row.account.kind === 'api' || !readingCurrent(row) || !row.windows.length) continue;
      const member = { row: row.row, account: row.account, unstable: row.unstable };
      if (!matchesReset(event, member)) continue;
      const local = event.confirmedAtBasis === 'observed' || event.confirmedAtBasis === 'firstSeen';
      const at = arrivalTime(event, member) ?? (local || !event.confirmedAt ? null : phase);
      latest = phase;
      result = { row, at: at !== null && at <= now ? at : null };
      break;
    }
  }
  return result;
}

export type TapeInputs = ReturnType<typeof tapeInputs>;
export const tapeFacts = (source: TapeInputs | EventSource) => 'notices' in source ? source : tapeInputs(source);
type EventView = { readonly model: { readonly data?: EventSource; readonly tape?: TapeInputs } | null };

export function noticesFor(inputs: TapeInputs, row: QuotaRow, now: number, end: number) {
  const account = row.account;
  if (!account || row.consent || account.kind === 'api') return [];
  return inputs.notices.flatMap(event => {
    if (event.rowId !== row.row.id || event.expires <= now || event.at > end ||
        (row.id === account.subscriptionRef && event.arrived.includes(row.id)) ||
        (event.plans?.length && !event.plans.includes(account.plan.id))) return [];
    if (event.dateEnd === undefined) return event.at >= now ? [event] : [];
    // The strip starts at now. Keep today's day-only mark at its left edge until the window closes.
    if (event.dateEnd <= now) return [];
    return [event.at < now ? { ...event, at: now } : event];
  });
}

export function quotaEvents(c: EventView, scope: readonly QuotaRow[], now: number) {
  const end = now + tapeSpan('30d');
  const events: QuotaEvent[] = [];
  const add = (row: QuotaRow, at: number, kind: EventKind, window?: QuotaWindow, dateOnly?: boolean) => {
    if ((at > now || at === now && dateOnly && kind === 'announced') && at <= end) events.push({ row, at, kind, window, dateOnly });
  };
  const inputs = c.model?.tape ?? tapeInputs(c.model?.data ?? {});
  // Every trusted run-out, also one past the thirty days the events stop at (a month can have 31).
  const runOuts: QuotaEvent[] = [];
  let allBlocked = scope.some(row => !usageOnly(row));
  for (const row of scope) {
    if (usageOnly(row)) continue;
    const windows = row.windows.filter(window => planWide(window) && window.remaining !== null && !window.stale);
    if (!readingCurrent(row) || !row.account) { allBlocked = false; continue; }
    if (row.account.kind === 'api') {
      allBlocked &&= row.account.credits?.balance === 0;
      continue;
    }
    const blocked = windows.filter(window => !window.full && window.remaining === 0);
    allBlocked &&= blocked.length > 0;
    if (row.eventCandidates) {
      for (const candidate of row.eventCandidates) {
        const { expiresAt, kind, priority, status, dateOnly, windowId } = candidate;
        const today = dateOnly && kind === 'announced';
        if (expiresAt <= now || (!today && candidate.at <= now)) continue;
        const at = today ? Math.max(now, candidate.at) : candidate.at;
        const window = windowId ? windows.find(item => item.wire.id === windowId) : undefined;
        if (windowId && !window) continue;
        const event = { row, window, at, kind, priority, status, dateOnly };
        if (kind === 'forecast') runOuts.push(event);
        if (at <= end) events.push(event);
      }
      continue;
    }
    // Compatibility for engines without displayEventsV1 or an omitted, over-budget entry.
    if (blocked.length && blocked.every(window => window.reset > now)) {
      const restoreAt = nextUnblockedReset(windows, now);
      if (restoreAt !== undefined) add(row, restoreAt, 'restore');
    }
    const returns = returnsWithinQuota(row, now);
    for (const window of windows) {
      if (!blocked.length && window.runOut !== null) {
        add(row, window.runOut, 'forecast', window);
        if (window.runOut > now) runOuts.push({ row, at: window.runOut, kind: 'forecast', window });
      }
      const overage = window.remaining === 0 && window.reset === returns;
      const long = (window.wire.durationSeconds ?? 0) >= 24 * HOUR / 1000;
      if (overage || long || window.runOut !== null) {
        if (blocked.includes(window) && events.some(event => event.row === row && event.at === window.reset && event.kind === 'restore')) continue;
        add(row, window.reset, overage ? 'overage' : 'reset', window);
      }
    }
    for (const event of noticesFor(inputs, row, now, end)) {
      if (!event.credit) add(row, event.at, event.confirmed ? 'confirmed' : 'announced', undefined, event.dateOnly);
    }
  }
  return { ordered: events.sort((a, b) => a.at - b.at), allBlocked, runOuts: runOuts.sort((a, b) => a.at - b.at) };
}

/** #2708: the listed subscriptions whose reading the engine withdrew for its age. */
export const expiredRows = (rows: readonly QuotaRow[]) =>
  rows.filter(row => !row.consent && row.display.availabilityNotice?.showWithAvailable);

/** #2708: what still goes ahead of the expiry notice on the Deck: a run-out or a return in the engine's seven days. */
export const expiryLead = (ordered: readonly QuotaEvent[], now: number) => firstQuotaEvent(ordered.filter(event =>
  (event.kind === 'forecast' || event.kind === 'restore' || event.kind === 'overage') && event.at <= now + tapeSpan('7d')));

export const keptAfterFailure = (row: QuotaRow) => !row.failed && row.stale && lastReadFailed(row.account);

/** #2592, #2990: kept numbers of failed reads give no availability conclusion. */
export const nothingReadable = (rows: readonly QuotaRow[]) =>
  rows.some(row => !row.consent) && rows.every(row => row.consent || row.failed || keptAfterFailure(row));

export function tapeNeighbours(events: readonly QuotaEvent[], now: number, offset: number) {
  const at = now + offset;
  const first = firstQuotaEvent(events);
  const next = offset || events[0]?.at === now ? events.find(event => event.at > at) : first;
  return { current: firstQuotaEvent(events.filter(event => event.at === at)), next,
    previous: at === first?.at ? undefined : events.filter(event => event.at < at).at(-1) };
}

/** #2067 leaves the Deck's ordinary resets on the tape. Expiry notices outrank only routine events. */
export function tapeConclusion(events: readonly QuotaEvent[], rows: readonly QuotaRow[], selected: QuotaRow | undefined,
    now: number, offset: number) {
  const { current, next } = tapeNeighbours(events, now, offset);
  const judged = rows.filter(row => !usageOnly(row));
  const unreadable = !selected && nothingReadable(judged);
  const scope = selected ? [selected] : rows;
  const old = expiredRows(scope);
  const headline = headlineOf(scope);
  const available = rows.some(item => item.display.available);
  const found = unreadable ? undefined : selected ?
    old[0]?.display.availabilityNotice ?? (onlyMcpCount(selected) ? selected.display.availabilityNotice : undefined) :
    judged.reduce<QuotaRow['display']['availabilityNotice']>((best, row) => {
    const candidate = row.consent ? undefined : row.display.availabilityNotice;
    return candidate && (candidate.showWithAvailable || !available) &&
      (!best || candidate.priority > best.priority) ? candidate : best;
  }, undefined);
  // #3206: beside the headline only the expiry notice still counts.
  const notice = headline && !found?.showWithAvailable ? undefined : found;
  const named = notice?.showWithAvailable && (!!selected || rows.some(row => row.display.readingUsable && !old.includes(row)));
  // A day at the left edge is a marker for today. Only a quota change can displace it at rest.
  const lead = !offset && current?.dateOnly && current.kind === 'announced'
    ? firstQuotaEvent(events.filter(event => event.kind === 'forecast' || event.kind === 'restore' || event.kind === 'overage')) ?? current
    : next;
  const event = offset ? current : unreadable ? undefined : !notice ? lead : notice.showWithAvailable ? expiryLead(events, now) :
    lead?.kind === 'forecast' || lead?.kind === 'overage' ? lead : undefined;
  const unavailable = judged.length > 0 && judged.every(row => row.display.readingUsable && !row.display.available);
  return { current, next, unreadable, old, headline, notice, named, event, unavailable };
}
