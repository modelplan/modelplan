// SPDX-License-Identifier: MIT
import { effectiveAt } from '../../calendar-data.js';
import { withoutConfirmedAnnouncements } from '../../reset-events.js';
import { resetArrival } from '../../reset-lifecycle.js';
import type { WireResetEvent } from '../../../generated/wire.js';
import { teGlanceConclusion, teGlanceWords } from '../../strings/te/quota.js';
import { readAt } from './page.js';
import { planWide, readingCurrent, returnsWithinQuota, subscriptionKeyNumber } from './quota.js';
import type { QuotaRow, QuotaWindow } from './quota.js';
import type { TE } from './state.js';
import { HOUR, nextUnblockedReset, tapeSpan } from './tape.js';

/** Two subscriptions of one tool are told apart by their plan. */
function memberName(c: TE, row: QuotaRow, local = c.local) {
  const twin = row.account?.plan.name && c.rows.filter(other => other.row.id === row.row.id).length > 1 ? local(row.account.plan.name) : '';
  return [local(row.row.name), twin].filter(Boolean).join(' ');
}

/** Use the quota lane label, adding the printed key only when that label is shared. */
export function resetAlertName(c: TE, member: string, language: 'en' | 'zh-CN') {
  const row = c.rows.find(other => other.id === member);
  if (!row) return undefined;
  const local = (name: {en: string; zh: string}) => language === 'en' ? name.en : name.zh;
  const label = memberName(c, row, local);
  const shared = c.rows.some(other => other !== row && other.row.id === row.row.id && memberName(c, other, local) === label);
  return shared ? label + ' ' + subscriptionKeyNumber(c.rows.indexOf(row)) : label;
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
    !!row.account && resetArrival(event, row.account.subscriptionRef) !== 'arrived' &&
    (!event.planIds?.length || event.planIds.includes(row.account.plan.id));
}

export function quotaEvents(c: TE, scope: readonly QuotaRow[], now: number) {
  const end = now + tapeSpan('30d');
  const events: QuotaEvent[] = [];
  const add = (row: QuotaRow, at: number, kind: EventKind, window?: QuotaWindow, dateOnly?: boolean) => {
    if (at > now && at <= end) events.push({ row, at, kind, window, dateOnly });
  };
  const resetEvents = withoutConfirmedAnnouncements(c.model?.data.details?.resetEvents ?? []);
  // Every trusted run-out, also one past the thirty days the events stop at (a month can have 31).
  const runOuts: QuotaEvent[] = [];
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
    for (const event of resetEvents) {
      if (!appliesReset(event, row, now)) continue;
      const at = effectiveAt(event.schedule);
      if (at !== null) add(row, at, event.status === 'confirmed' ? 'confirmed' : 'announced', undefined, event.schedule?.precision === 'date');
    }
  }
  return { ordered: events.sort((a, b) => a.at - b.at), allBlocked, runOuts: runOuts.sort((a, b) => a.at - b.at) };
}

/** #2708: the listed subscriptions whose reading the engine withdrew for its age. */
export const expiredRows = (rows: readonly QuotaRow[]) =>
  rows.filter(row => !row.consent && row.display.availabilityNotice?.showWithAvailable);

/** #2708: the expiry notice's sentence with the old subscriptions named. */
export const expiredHeading = (c: TE, old: readonly QuotaRow[]) => teGlanceConclusion[c.appearance.locale]
  .expired(old.map(row => memberName(c, row)).join(c.text('listSeparator')), old.length);

/** #2708: what an expired row of an All list says where its plan stood, so that it reads as old whatever leads the line:
 *  when it was last read, else that it is out of date. Empty for any other row. */
export function expiredStatus(c: TE, row: QuotaRow, now: number): string {
  if (!expiredRows([row]).length) return '';
  const words = teGlanceWords[c.appearance.locale];
  return Number.isFinite(row.observed) ? words.lastRead(readAt(c, row.observed, now)) : words.outOfDate;
}

/** #2708: what still goes ahead of the expiry notice on the Deck: a run-out or a return in the engine's seven days. */
export const expiryLead = (ordered: readonly QuotaEvent[], now: number) => firstQuotaEvent(ordered.filter(event =>
  (event.kind === 'forecast' || event.kind === 'restore' || event.kind === 'overage') && event.at <= now + tapeSpan('7d')));
