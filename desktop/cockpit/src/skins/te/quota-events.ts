// SPDX-License-Identifier: MIT
import { expiredRows, type EventKind } from '../../display/events.js';
import { teGlanceConclusion, teGlanceWords } from '../../strings/te/quota.js';
import { laneMemberName } from '../../display/member-labels.js';
import { readAt } from './page.js';
import { type QuotaRow } from './quota.js';
import type { TE } from './state.js';

export { isTapeEstimate, quotaEvents } from '../../display/events.js';
export const tapeEventMark = (kind: EventKind) => kind === 'forecast' ? '····' : kind === 'announced' ? '◇' : kind === 'confirmed' ? '◆' : '│';

export { sharedKeySuffix, subscriptionKeyNumber } from '../../display/member-labels.js';

/** #2708: the expiry notice's sentence with the old subscriptions named. */
export const expiredHeading = (c: TE, old: readonly QuotaRow[]) => teGlanceConclusion[c.appearance.locale]
  .expired(old.map(row => laneMemberName(c.rows, row, c.local)).join(c.text('listSeparator')), old.length);

/** #2708: what an expired row of an All list says where its plan stood, so that it reads as old whatever leads the line:
 *  when it was last read, else that it is out of date. Empty for any other row. */
export function expiredStatus(c: TE, row: QuotaRow, now: number): string {
  if (!expiredRows([row]).length) return '';
  const words = teGlanceWords[c.appearance.locale];
  return Number.isFinite(row.observed) ? words.lastRead(readAt(c, row.observed, now)) : words.outOfDate;
}
