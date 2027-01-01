// SPDX-License-Identifier: MIT
import { teGlanceConclusion } from '../strings/te/quota.js';
import { PAGE_SIZE, type QuotaRow } from './quota.js';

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
export function laneMemberName(rows: readonly QuotaRow[], row: QuotaRow, local: (name: QuotaRow['row']['name']) => string) {
  const twin = row.account?.plan.name && rows.filter(other => other.row.id === row.row.id).length > 1 ? local(row.account.plan.name) : '';
  return [local(row.row.name), twin].filter(Boolean).join(' ');
}

/** Use the quota lane label, adding the printed key only when that label is shared. */
export function resetAlertName(rows: readonly QuotaRow[], member: string, language: 'en' | 'zh-CN') {
  const row = rows.find(other => other.id === member);
  if (!row) return undefined;
  const local = (name: {en: string; zh: string}) => language === 'en' ? name.en : name.zh;
  return laneMemberName(rows, row, local) + sharedKeySuffix(rows, row, local, language);
}
