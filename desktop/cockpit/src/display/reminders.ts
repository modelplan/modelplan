// SPDX-License-Identifier: MIT
import { alertsRestore, alertsUsedUpBack, consentWaiting, readingKeptForecast } from '../../generated/catalogue.js';
import { announcedDate, effectiveAt } from '../calendar-data.js';
import { dayOffset } from '../calendar-time.js';
import type { CautionItem } from '../caution.js';
import { unreadableCause, unreadableCauseKey } from '../../shared/runtime/alert-sentence.js';
import { tables } from '../../shared/runtime/i18n.js';
import { relativeMoment } from '../../shared/runtime/mfd-pages/fmt.js';
import { teCopy, teDuration } from '../strings/te/common.js';
import { teEventMonthDay, teQuotaNoun, teQuotaWords } from '../strings/te/quota.js';
import { teReminderWords } from '../strings/te/reminders.js';
import { readTime } from './observation.js';
import { HOUR } from './events.js';
import { tapePlateTime } from './tape.js';
import type { QuotaRow } from './quota.js';

export function projectReminders(items: CautionItem[], rows: readonly QuotaRow[], now: number,
    locale: keyof typeof teCopy, shortTime?: (at: number) => string) {
  // A retained reading needs a cause to appear in Alerts. Its age alone belongs beside the reading.
  const listed = items.filter(item => item.kind !== 'stale' || item.failure);
  const words = teReminderWords[locale];
  const lang = locale === 'en' ? 'en' : 'zh';
  const duration = (minutes: number) => teDuration(locale, Math.max(0, Math.floor(minutes)));
  // A moment reads as on the tape: today the time alone, within six days its weekday, further out the date.
  const moment = (at: number) => tapePlateTime(locale, at, now,
    new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  const day = new Date(now);
  const yesterday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1);
  day.setHours(0, 0, 0, 0);
  // A last good reading. `moment` reads every earlier day as a weekday, so from a week back it takes the date.
  const past = (at: number) => at >= new Date(day.getFullYear(), day.getMonth(), day.getDate() - 6).getTime() ? moment(at) :
    teEventMonthDay[locale](new Date(at)) + ' ' + readTime(locale, at, at, shortTime);
  const date = (at?: number) => {
    if (at == null || !Number.isFinite(at)) return undefined;
    const value = new Date(at);
    const tomorrow = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    const label = at >= day.getTime() && at < tomorrow.getTime() ?
      value.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) :
      at >= yesterday.getTime() && at < day.getTime() ? words.yesterday :
        value.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    return { datetime: value.toISOString(), label };
  };
  return listed.map(item => {
    const name = item.who?.[lang];
    const forecast = item.quota?.runOutMinutes != null && item.quota.remaining > 0;
    let sentence = item.text[lang].replace(/。$/, '');
    const keychainBusy = item.failure?.code === 'keychain_temporarily_unavailable' ? item.failure : null;
    if (item.failure?.reason) {
      sentence = words.keychainBusy.replace('{name}', item.failure.name[lang]).replace('{cause}', item.failure.reason[lang]);
    } else if (keychainBusy) {
      sentence = words.keychainBusy.replace('{name}', keychainBusy.name[lang]).replace('{cause}', teQuotaWords[locale].keychainBusy);
    } else if (item.failure && unreadableCauseKey(item.failure.code, item.failure.tool)) {
      const { code, tool } = item.failure;
      // Only an expired login is called one: "not signed in" and the other causes keep their own words.
      const template = code === 'login_expired' || code === 'http_401' ? words.signedOut : words.unreadable;
      sentence = template.replace('{name}', item.failure.name[lang]).replace('{cause}', unreadableCause(code, tool)![lang]);
    } else if (item.failure && item.kind === 'stale') {
      // No short cause: the row still says the read failed, and when it last worked.
      const ok = item.failure.lastSuccessfulAt!;
      sentence = words.cantRead.replace('{name}', item.failure.name[lang]) +
        (Number.isFinite(ok) ? words.lastOk.replace('{time}', past(ok)) : '');
    } else if (item.reserve) {
      const { count, expiresAt } = item.reserve;
      sentence = (count === 1 ? words.reserve : words.reserves).replace('{name}', item.reserve.name[lang])
        .replace('{n}', String(count)).replace('{time}', duration((expiresAt - now) / 60_000));
    } else if (item.announced) {
      const { name: subscription, schedule, relative } = item.announced;
      // A quoted time is the published one. Only the middle of a range is rounded, as the tape and the calendar round it;
      // that, and a time published as approximate, is marked. A date-only schedule has no time to show; it may name
      // the date is approximate when the window covers more than one local day. Its end is exclusive.
      const from = Date.parse(schedule.from), through = Date.parse(schedule.through), point = through === from;
      const date = announcedDate(schedule, now);
      const at = date?.at ?? (point ? from : relative?.middle ?? effectiveAt(schedule)!);
      const about = date ? through > from && dayOffset(from, through - 1) > 0 : !point || schedule.precision === 'approximate';
      if (relative) {
        const time = relativeMoment(at, { now, lang: locale });
        sentence = String(tables[locale][relative.key]).replace('{s}', subscription[lang])
          .replace('{at}', about ? words.about.replace('{time}', time) : time);
      } else {
        const when = date ? teEventMonthDay[locale](new Date(at)) : moment(at);
        sentence = (about ? words.announcedAbout : words.announced).replace('{name}', subscription[lang]).replace('{time}', when);
      }
    } else if (name && item.quota?.keptForecast && item.at != null) {
      const label = item.quota.window[lang];
      const word = words.windows[label] ?? label;
      const window = locale === 'en' ? word.charAt(0).toUpperCase() + word.slice(1) : teQuotaNoun(locale, word, true);
      const time = readTime(locale, item.at, now, shortTime);
      sentence = name + ' ' + readingKeptForecast(locale, { window, pct: String(Math.round(item.quota.remaining)), time });
    } else if (name && item.quota) {
      const { window, remaining, resetMinutes, runOutMinutes } = item.quota;
      // Nothing left has its own sentence, with the time it returns; anything left above that never reads as 0%.
      // D759: a forecast is rounded down to the quarter hour, as the Quota page rounds the same run-out.
      const condition = remaining <= 0 ?
        words.usedUp + (resetMinutes === null ? '' : alertsUsedUpBack(locale, { time: moment(Math.round(now + resetMinutes * 60_000)) })) :
        runOutMinutes !== null ?
          words.runOut.replace('{time}', moment(Math.floor(Math.round(now + runOutMinutes * 60_000) / (HOUR / 4)) * (HOUR / 4))) :
          words.remaining.replace('{pct}', remaining < 1 ? '<1' : String(Math.round(remaining))) +
            (resetMinutes === null ? '' : alertsRestore(locale, { time: duration(resetMinutes) }));
      // #2988: the name takes 额 unless it says it already or is numbered; a number keeps a space before 约 or 已.
      // #3192: a forecast names the quota in full (每周额度, never 周额) and opens with what it assumes.
      const forecasts = remaining > 0 && runOutMinutes !== null;
      const noun = teQuotaNoun(locale, forecasts && locale === 'zh-CN' ? window[lang] : words.windows[window[lang]] ?? window[lang], forecasts);
      const gap = (remaining <= 0 || forecasts) && /\d$/.test(noun) ? words.runOutGap : '';
      sentence = (forecasts ? words.runOutLead : '') + name + ' ' + condition.replace('{window}', noun + gap);
    } else if (name && item.peak && item.at != null) {
      sentence = name + ' ' + (item.at > now ? words.peakSoon.replace('{time}', duration((item.at - now) / 60_000)) : words.peakNow);
      if (item.at > now && item.peak.endsAt !== null) {
        const minutes = Math.floor((item.peak.endsAt - item.at) / 60_000);
        const length = minutes > 0 && minutes < 1440 && minutes % 60 === 0 ?
          words.peakHours.replace('{n}', String(minutes / 60)) : duration(minutes);
        sentence += words.separator + words.peakDuration.replace('{time}', length);
      }
      if (item.peak.tentative) sentence += words.tentative;
    }
    const failure = item.readFailure;
    const retry = keychainBusy || failure?.cause === 'causeNetwork' || failure?.cause === 'causeSignIn';
    const lastSuccessfulAt = keychainBusy?.lastSuccessfulAt ?? failure?.lastSuccessfulAt;
    const last = lastSuccessfulAt !== undefined && Number.isFinite(lastSuccessfulAt) ?
      teQuotaWords[locale].lastSuccessful + readTime(locale, lastSuccessfulAt, now, shortTime) : '';
    // A quota row does not repeat the banked-reset count (item.detail): an expiring reserve has its own row.
    const action = item.settings ? retry ? 'reminder-retry' : 'reminder-settings' : undefined;
    const formatFailed = item.failure?.code === 'schema_changed';
    const member = rows.find(row => row.id === item.member && !row.consent);
    const word = member && (item.announced?.name[lang] ?? item.resetName?.[lang] ?? member.row.name[lang]);
    const at = word ? sentence.indexOf(word) : -1;
    return {
      stable: item.stable, member: item.member, unreadID: item.unreadID, level: item.level, news: item.news,
      sentence, explicitLink: !!item.resetName, linkStart: at, linkEnd: at < 0 ? 0 : at + word!.length, forecast, last, action, tip: item.tip?.[lang],
      formatFailed, date: item.quota?.keptForecast ? undefined : date(item.at),
    } as const;
  });
}

export type DisplayReminder = ReturnType<typeof projectReminders>[number];

export function pendingReminder(locale: keyof typeof teCopy, name: string) {
  return name + ' · ' + consentWaiting(locale);
}
