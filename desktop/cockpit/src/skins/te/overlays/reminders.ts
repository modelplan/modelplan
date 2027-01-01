// SPDX-License-Identifier: MIT
import { alertsUpdateAvailable, alertsUpdateUnread, alertsViewUpdate, consentWaiting } from '../../../../generated/catalogue.js';
import { announcedDate, effectiveAt } from '../../../calendar-data.js';
import { dayOffset } from '../../../calendar-time.js';
import type { CautionItem } from '../../../caution.js';
import { pagesFor } from '../../../display/pages.js';
import { reminderUnreadIDs } from '../../../caution-ack.js';
import { unreadableCause, unreadableCauseKey } from '../../../../shared/runtime/alert-sentence.js';
import { tables } from '../../../../shared/runtime/i18n.js';
import { relativeMoment } from '../../../../shared/runtime/mfd-pages/fmt.js';
import { teCommonWords, teDuration, teFixedKeys } from '../../../strings/te/common.js';
import { teEventMonthDay, teQuotaNoun, teQuotaWords } from '../../../strings/te/quota.js';
import { teReminderWords } from '../../../strings/te/reminders.js';
import { icon, print } from '../controls.js';
import { readAt } from '../page.js';
import { leadRow } from '../label.js';
import type { TE } from '../state.js';
import { escapeHTML as html, HOUR, tapePlateTime } from '../tape.js';

export function paintReminderKey(c: TE, now: number) {
  const reminders = pagesFor(c.model).alerts(c.rows, now, c.redBelow, c.yellowBelow, c.managedSubscriptions);
  const unreadIDs = reminderUnreadIDs(reminders.flatMap(item => item.unreadID ? [item.unreadID] : []), c.appearance.teUpdateRead ? undefined : c.appearance.teUpdateReminder);
  c.openedAlertIDs = c.alerts ? c.openedAlertIDs ?? unreadIDs : null;
  const unreadCount = unreadIDs.length, reminderKey = c.get<HTMLButtonElement>('te-alert');
  const reminderWords = teReminderWords[c.appearance.locale];
  const unreadLabel = unreadCount ? reminderWords.unread.replace('{n}', String(unreadCount)) : reminderWords.none;
  const alertsLabel = print(c, reminderKey, teFixedKeys[c.appearance.locale]['key-alert']).text;
  if (reminderKey.dataset.locale !== c.appearance.locale) {
    reminderKey.innerHTML = icon(6) + alertsLabel + '<i class="te-reminder-lamp" aria-hidden="true"></i>';
    reminderKey.dataset.locale = c.appearance.locale;
  }
  reminderKey.setAttribute('aria-label', unreadCount ? `${alertsLabel} · ${unreadLabel}` : alertsLabel);
  if (reminderKey.dataset.unread === '0' && unreadCount > 0 && c.active && !c.alerts &&
      c.root.dataset.tourStep === undefined && c.root.dataset.reduceMotion !== 'true' &&
      performance.now() - (c.lastReminderGlow ?? -Infinity) >= 2000 &&
      performance.now() - (c.wokeAt ?? -Infinity) >= 10_000) {
    c.lastReminderGlow = performance.now();
    reminderKey.querySelector('.te-reminder-lamp')?.animate(
      [{ boxShadow: '0 0 0 0 rgb(246 246 242 / .65)' }, { boxShadow: '0 0 0 7px rgb(246 246 242 / 0)' }],
      { duration: 500 });
  }
  reminderKey.dataset.unread = String(unreadCount);
  reminderKey.setAttribute('aria-pressed', String(c.alerts));
  reminderKey.title = c.alerts ? reminderWords.close : unreadLabel;
  return { reminders, unreadCount, unreadLabel };
}

function reminderAction(c: TE, action: 'reminder-settings' | 'reminder-retry') {
  const locale = c.appearance.locale;
  const label = action === 'reminder-retry' ? teReminderWords[locale].retry : teCommonWords[locale].subscriptions;
  const keyName = locale === 'zh-CN' ? `「${label}」` : label;
  return `<button type="button" class="te-reminder-action" data-act="${action}">${html(keyName)}<span aria-hidden="true"> ⏎</span></button>`;
}

function reminderRows(c: TE, items: CautionItem[], now: number) {
  const { locale } = c.appearance;
  const words = teReminderWords[locale];
  const firstUnread = items.find(item => item.unreadID);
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
    teEventMonthDay[locale](new Date(at)) + ' ' + c.shortTime(at);
  const date = (at?: number) => {
    if (at == null || !Number.isFinite(at)) return '';
    const value = new Date(at);
    const tomorrow = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    const label = at >= day.getTime() && at < tomorrow.getTime() ?
      value.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) :
      at >= yesterday.getTime() && at < day.getTime() ? words.yesterday :
        value.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    return `<time datetime="${value.toISOString()}">${html(label)}</time>`;
  };
  return items.map(item => {
    const name = item.who?.[lang];
    const unread = item.unreadID !== undefined;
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
    } else if (name && item.quota) {
      const { window, remaining, resetMinutes, runOutMinutes } = item.quota;
      // Nothing left has its own sentence, with the time it returns; anything left above that never reads as 0%.
      // D759: a forecast is rounded down to the quarter hour, as the Quota page rounds the same run-out.
      const condition = remaining <= 0 ?
        words.usedUp + (resetMinutes === null ? '' : words.usedUpBack.replace('{time}', moment(Math.round(now + resetMinutes * 60_000)))) :
        runOutMinutes !== null ?
          words.runOut.replace('{time}', moment(Math.floor(Math.round(now + runOutMinutes * 60_000) / (HOUR / 4)) * (HOUR / 4))) :
          words.remaining.replace('{pct}', remaining < 1 ? '<1' : String(Math.round(remaining))) +
            (resetMinutes === null ? '' : words.restore.replace('{time}', duration(resetMinutes)));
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
      `<small>${html(teQuotaWords[locale].lastSuccessful + readAt(c, lastSuccessfulAt, now))}</small>` : '';
    // A quota row does not repeat the banked-reset count (item.detail): an expiring reserve has its own row.
    const followup = item.settings ? reminderAction(c, retry ? 'reminder-retry' : 'reminder-settings') : '';
    const tip = item.tip ? ` title="${html(c.local(item.tip))}"` : '';
    const news = item.news ? ` data-news="${html(item.news)}"` : '';
    const member = c.rows.find(row => row.id === item.member && !row.consent);
    const word = member && (item.announced?.name[lang] ?? item.resetName?.[lang] ?? c.local(member.row.name));
    const at = word ? sentence.indexOf(word) : -1;
    const link = at >= 0 ? leadRow(item.stable, item.member) : '';
    const nameText = item.resetName ? '<span data-lead-action>' + html(word ?? '') + '</span>' : html(word ?? '');
    const text = link ? html(sentence.slice(0, at)) + nameText + '<span class="te-lead-mark" aria-hidden="true"></span>' +
      html(sentence.slice(at + word!.length)) : html(sentence);
    const record = link && item.unreadID ? ` data-unread-id="${html(item.unreadID)}"` : '';
    return `<li${news}${link}${record} data-level="${item.level}" data-newest="${item === firstUnread}" data-unread="${unread}" data-forecast="${forecast}"${tip}>
      <i aria-hidden="true">${forecast ? '!' : ''}</i><span>${text}${last}${followup}</span>${date(item.at)}</li>`;
  }).join('');
}

export function remindersHTML(c: TE, { reminders, unreadCount, unreadLabel }: ReturnType<typeof paintReminderKey>,
  now: number, pending: readonly { name: string }[]) {
  const reminderWords = teReminderWords[c.appearance.locale];
  // A retained reading is a reminder only for a real cause; its age alone is shown beside the reading itself.
  const listed = reminders.filter(item => item.kind !== 'stale' || item.failure);
  const pendingRows = pending.map(tool =>
    `<li data-level="grey"><i aria-hidden="true"></i><span>${html(tool.name)} · ${consentWaiting(c.appearance.locale)}${reminderAction(c, 'reminder-settings')}</span></li>`).join('');
  const { locale, teUpdateReminder, teUpdateRead, teUpdateVersion, teUpdateSummary, teCanUpdate } = c.appearance;
  const detail = [teUpdateVersion, teUpdateSummary].filter(Boolean).join(' · ');
  const title = alertsUpdateAvailable(locale);
  const spoken = [title, teUpdateVersion, teUpdateSummary, teUpdateRead ? '' : alertsUpdateUnread(locale)]
    .filter(Boolean).join(locale === 'en' ? ', ' : '，');
  const button = teCanUpdate ?
    `<button class="te-reminder-action" data-act="update" type="button">${html(alertsViewUpdate(locale))}</button>` : '';
  const update = teUpdateReminder ? `<li data-update-offer data-level="blue" data-unread="${!teUpdateRead}">
    <i aria-hidden="true"></i><span role="group" aria-label="${html(spoken)}">${html(title)}${detail ? `<small>${html(detail)}</small>` : ''} </span>
    ${button}</li>` : '';
  return `<section data-role="te-reminder-list">${listed.length || pending.length || update ?
    `<h2>${c.text('alerts')} <span class="te-unread-count">${html(unreadCount ? unreadLabel : reminderWords.allRead)}</span>
      <small>${reminderWords.hide}</small></h2>
    <ul class="te-reminders">${update}${reminderRows(c, listed, now)}${pendingRows}</ul>` :
    `<h2><span>${reminderWords.noReminders}</span><small>${reminderWords.hide}</small></h2>`}</section>`;
}
