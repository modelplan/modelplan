// SPDX-License-Identifier: MIT
import { teCopy, teCountdown } from '../strings/te/common.js';
import { keptAfterFailure } from './events.js';
import type { QuotaRow } from './quota.js';

type Locale = keyof typeof teCopy;
export type ObservationFormat = { shortTime: (at: number) => string; since: (minutes: number) => string };

/** Calendar days, not 24 hours. */
function daysBefore(observed: number, now: number): number {
  const day = (at: number) => {
    const date = new Date(at);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  return Math.round((day(now) - day(observed)) / 86_400_000);
}

/** Q2: today a time, yesterday the word, earlier the month and day. */
export function readTime(locale: Locale, observed: number, now: number, shortTime?: (at: number) => string): string {
  const days = daysBefore(observed, now);
  const date = new Date(observed);
  if (days <= 0) return shortTime?.(observed) ?? date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (days === 1) return teCopy[locale].yesterday;
  return (date.getMonth() + 1) + '/' + date.getDate();
}

export function observation(locale: Locale, row: QuotaRow, now: number, narrow = false,
    format?: ObservationFormat): string {
  const words = teCopy[locale];
  const time = () => readTime(locale, row.observed, now, format?.shortTime);
  if (!Number.isFinite(row.observed)) return row.failed ? words.cannotRead : '';
  if (row.failed || keptAfterFailure(row)) {
    if (!narrow) return words.failed + time();
    return words.failedShort + (daysBefore(row.observed, now) === 1 ? words.yesterdayShort : time());
  }
  if (!row.stale) return '';
  const minutes = (now - row.observed) / 60_000;
  return minutes < 60 ? (format?.since(minutes) ?? teCountdown(locale, minutes)) + words.ago : words.last + time();
}
