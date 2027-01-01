// SPDX-License-Identifier: MIT
import { expiredRows, type EventKind } from './events.js';
import { teGlanceConclusion, teGlanceWords } from '../strings/te/quota.js';
import { readTime } from './observation.js';
import { PAGE_SIZE, type QuotaRow } from './quota.js';
import type { QuotaContext } from './quota-context.js';

export { isTapeEstimate, quotaEvents } from './events.js';
export const tapeEventMark = (kind: EventKind) => kind === 'forecast' ? '····' : kind === 'announced' ? '◇' : kind === 'confirmed' ? '◆' : '│';

/** The four physical subscription keys repeat on each page. */
export const subscriptionKeyNumber = (index: number) => index % PAGE_SIZE + 1;

/** Use the same physical key on the row, strip and alert when the tool and plan both coincide. */
export function sharedKeySuffix(rows: readonly QuotaRow[], row: QuotaRow, local: (name: QuotaRow['row']['name']) => string,
  language?: 'en' | 'zh-CN') {
  if (!row.account) return '';
  const plan = row.account.plan.name ? local(row.account.plan.name) : '';
  const index = rows.indexOf(row);
  const key = subscriptionKeyNumber(index);
  let suffix = '';
  for (const [position, other] of rows.entries()) {
    if (other === row || other.row.id !== row.row.id || !other.account) continue;
    if ((other.account.plan.name ? local(other.account.plan.name) : '') !== plan) continue;
    suffix = ' ' + key;
    if (language && subscriptionKeyNumber(position) === key) {
      return suffix + teGlanceConclusion[language].page(Math.floor(index / PAGE_SIZE) + 1);
    }
  }
  return suffix;
}

/** Two subscriptions of one tool are told apart by their plan. */
function memberName(c: Pick<QuotaContext, 'rows'>, row: QuotaRow, local: (name: QuotaRow['row']['name']) => string) {
  const twin = row.account?.plan.name && c.rows.filter(other => other.row.id === row.row.id).length > 1 ? local(row.account.plan.name) : '';
  return [local(row.row.name), twin].filter(Boolean).join(' ');
}

/** Use the quota lane label, adding the printed key only when that label is shared. */
export function resetAlertName(c: Pick<QuotaContext, 'rows'>, member: string, language: 'en' | 'zh-CN') {
  const row = c.rows.find(other => other.id === member);
  if (!row) return undefined;
  const local = (name: {en: string; zh: string}) => language === 'en' ? name.en : name.zh;
  return memberName(c, row, local) + sharedKeySuffix(c.rows, row, local, language);
}

/** #2708: the expiry notice's sentence with the old subscriptions named. */
export const expiredHeading = (c: QuotaContext, old: readonly QuotaRow[]) => teGlanceConclusion[c.appearance.locale]
  .expired(old.map(row => memberName(c, row, c.local)).join(c.text('listSeparator')), old.length);

/** #2708: what an expired row of an All list says where its plan stood, so that it reads as old whatever leads the line:
 *  when it was last read, else that it is out of date. Empty for any other row. */
export function expiredStatus(c: QuotaContext, row: QuotaRow, now: number): string {
  if (!expiredRows([row]).length) return '';
  const words = teGlanceWords[c.appearance.locale];
  return Number.isFinite(row.observed) ? words.lastRead(readTime(c.appearance.locale, row.observed, now, c.shortTime)) : words.outOfDate;
}
