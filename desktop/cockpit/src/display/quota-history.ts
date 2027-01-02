// SPDX-License-Identifier: MIT
import type { WireCockpitData, WireCockpitPastQuotaWeeks, WireCockpitQuotaDay, WireCockpitQuotaDays } from '../../generated/wire.js';
import * as words from '../../generated/catalogue.js';
import { hhmm, monthDay, startOfDay } from '../calendar-time.js';
import { teRangeNames } from '../strings/te/common.js';
import type { QuotaDisplayContext } from './quota-context.js';
import { keptAfterFailure } from './events.js';
import { planWide, type QuotaRow } from './quota.js';

type Locale = QuotaDisplayContext['appearance']['locale'];

/** Keep the selected subscription's verdicts only. The clock here is the live clock, even during a preview. */
export function quotaHistoryFacts(data: WireCockpitData, ref: string | null | undefined, now: number) {
  const history = data.history;
  if (!ref || history?.coverage !== 'local-history') return undefined;
  const days = history.quotaDays?.find(entry => entry.subscriptionRef === ref);
  const today = days?.days.at(-1);
  const weeks = history.cycles?.find(group => group.subscriptionRef === ref && group.kind === 'weekly')?.pastQuotaWeeks;
  return { now, days: today?.today && startOfDay(now) === Date.parse(today.day + 'T00:00:00') ? days : undefined, weeks };
}

function todayLine(locale: Locale, quota: string, day: WireCockpitQuotaDay) {
  const label = teRangeNames[locale].today;
  if (day.state === 'no_reading') {
    const text = words.quotaTodayEmpty(locale);
    return { label, text, title: text, muted: true };
  }
  if (day.state === 'not_enough_readings' || day.usedPercent == null) {
    return { label, text: words.quotaTodayIncomplete(locale), title: words.quotaTodayIncompleteTitle(locale), muted: true };
  }
  const used = String(day.usedPercent);
  if (day.state === 'since' && day.since) {
    const time = hhmm(Date.parse(day.since));
    return { label, text: words.quotaTodaySince(locale, { quota, used, time }),
      title: words.quotaTodaySinceTitle(locale, { quota, used, time }), muted: false };
  }
  return { label, text: words.quotaTodayUsed(locale, { quota, used }),
    title: words.quotaTodayUsedTitle(locale, { quota, used }), muted: false };
}

function recentDays(locale: Locale, quota: string, facts: WireCockpitQuotaDays) {
  const previous = facts.days.filter(day => !day.today).slice(-3);
  if (!previous.length) return undefined;
  const items = previous.map(day => {
    const at = Date.parse(day.day + 'T12:00:00');
    const date = locale === 'zh-CN' ? monthDay(at) : new Date(at).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    if (day.usedPercent == null) {
      return { date, text: words.quotaDayIncomplete(locale), title: words.quotaDayIncompleteTitle(locale, { date }) };
    }
    const used = String(day.usedPercent);
    if (day.state === 'since' && day.since) {
      const time = hhmm(Date.parse(day.since));
      return { date, text: words.quotaDaySince(locale, { used, time }),
        title: words.quotaDaySinceTitle(locale, { date, used, quota, time }) };
    }
    return { date, text: used + '%', title: words.quotaDayUsedTitle(locale, { date, used, quota }) };
  });
  return { label: words.quotaDays(locale), caption: locale === 'en' ? words.quotaRecentDays(locale) : '',
    title: words.quotaDaysTitle(locale, { quota }), items, total: words.quotaDaysTotal(locale, { used: String(facts.usedPercent) }) };
}

function pastWeeks(locale: Locale, windowId: string, facts: WireCockpitPastQuotaWeeks) {
  const counted = String(facts.counted);
  if (facts.state === 'all_ran_out') {
    return { windowId, text: words.quotaWeeksAllOut(locale, { counted }), title: words.quotaWeeksAllOutTitle(locale, { counted }) };
  }
  if (facts.averageLeft == null) return undefined;
  const left = String(facts.averageLeft);
  if (facts.state === 'none_ran_out') {
    return { windowId, text: words.quotaWeeksAllLasted(locale, { counted, left }),
      title: words.quotaWeeksAllLastedTitle(locale, { counted, left }) };
  }
  if (facts.state !== 'some_ran_out') return undefined;
  const ranOut = String(facts.ranOut), lasted = String(facts.lasted);
  const count = locale === 'en' ? lasted : ranOut;
  if (facts.lasted === 1) {
    return { windowId, text: words.quotaWeeksOne(locale, { count, counted, left }),
      title: words.quotaWeeksOneTitle(locale, { ranOut, counted, left }) };
  }
  return { windowId, text: words.quotaWeeksSome(locale, { count, counted, left }),
    title: words.quotaWeeksSomeTitle(locale, { ranOut, counted, lasted, left }) };
}

export function projectQuotaHistory(c: QuotaDisplayContext, row: QuotaRow) {
  const locale = c.appearance.locale;
  const { days, weeks } = row.history ?? {};
  const weekly = row.windows.find(w => w.wire.role === 'weekly' && w.wire.limitKey === 'main' && planWide(w) && w.remaining != null);
  const verdict = weeks && weekly && pastWeeks(locale, weekly.wire.id, weeks);
  const window = days && row.windows.find(w => w.wire.id === days.windowId && w.wire.role === days.kind && w.remaining != null);
  const today = days?.days.at(-1);
  if (!row.history || !days || !today || !window) return { weeks: verdict };
  const quota = days.kind === 'weekly' ? words.quotaWeekly(locale) : words.quotaMonthly(locale);
  if (row.failed || keptAfterFailure(row)) {
    const observed = Date.parse(window.wire.observedAt ?? '');
    const now = row.history.now;
    if (today.usedPercent == null || !(observed <= now) || startOfDay(observed) !== startOfDay(now)) return { weeks: verdict };
    const figure = { quota, used: String(today.usedPercent), time: hhmm(observed) };
    // A day first read late counts from that reading: "as of" would pass its share off as the whole day's.
    const text = today.state === 'since' && today.since ?
      words.quotaTodayFailedSince(locale, { ...figure, since: hhmm(Date.parse(today.since)) }) :
      words.quotaTodayFailed(locale, figure);
    return { weeks: verdict, today: { label: teRangeNames[locale].today, text, title: text, muted: true } };
  }
  if (window.stale || row.stale) return { weeks: verdict };
  return { weeks: verdict, today: todayLine(locale, quota, today), days: recentDays(locale, quota, days) };
}
