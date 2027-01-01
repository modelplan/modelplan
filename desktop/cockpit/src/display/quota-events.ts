// SPDX-License-Identifier: MIT
import { expiredRows, type EventKind } from './events.js';
import { teGlanceConclusion, teGlanceWords } from '../strings/te/quota.js';
import { readTime } from './observation.js';
import type { QuotaRow } from './quota.js';
import type { QuotaContext } from './quota-context.js';

export { isTapeEstimate, quotaEvents } from './events.js';
export const tapeEventMark = (kind: EventKind) => kind === 'forecast' ? '····' : kind === 'announced' ? '◇' : kind === 'confirmed' ? '◆' : '│';

/** Two subscriptions of one tool are told apart by their plan. */
function memberName(c: QuotaContext, row: QuotaRow) {
  const twin = row.account?.plan.name && c.rows.filter(other => other.row.id === row.row.id).length > 1 ? c.local(row.account.plan.name) : '';
  return [c.local(row.row.name), twin].filter(Boolean).join(' ');
}

/** #2708: the expiry notice's sentence with the old subscriptions named. */
export const expiredHeading = (c: QuotaContext, old: readonly QuotaRow[]) => teGlanceConclusion[c.appearance.locale]
  .expired(old.map(row => memberName(c, row)).join(c.text('listSeparator')), old.length);

/** #2708: what an expired row of an All list says where its plan stood, so that it reads as old whatever leads the line:
 *  when it was last read, else that it is out of date. Empty for any other row. */
export function expiredStatus(c: QuotaContext, row: QuotaRow, now: number): string {
  if (!expiredRows([row]).length) return '';
  const words = teGlanceWords[c.appearance.locale];
  return Number.isFinite(row.observed) ? words.lastRead(readTime(c.appearance.locale, row.observed, now, c.shortTime)) : words.outOfDate;
}
