// SPDX-License-Identifier: MIT
import { effectiveAt } from '../../../calendar-data.js';
import { cautionItems, type CautionItem } from '../../../caution.js';
import { reminderUnreadIDs } from '../../../caution-ack.js';
import { unreadableCause, unreadableCauseKey } from '../../../../shared/runtime/alert-sentence.js';
import { teCommonWords, teDuration } from '../../../strings/te/common.js';
import { teEventMonthDay, teQuotaWords } from '../../../strings/te/quota.js';
import { teReminderWords } from '../../../strings/te/reminders.js';
import { icon, print } from '../controls.js';
import type { TE } from '../state.js';
import { escapeHTML as html, HOUR, tapePlateTime } from '../tape.js';

export function paintReminderKey(c: TE, now: number) {
  const visibleMembers = c.managedSubscriptions ? new Set(c.rows.map(row => row.id)) : null;
  const reminders = c.model ? cautionItems(c.model.data, now, c.redBelow, c.yellowBelow, true, (member, window) =>
    c.rows.find(row => row.id === member)?.windows.find(entry => entry.wire.id === window)?.runOut ?? null)
    .filter(item => item.topic !== 'advice' && (!visibleMembers || visibleMembers.has(item.member))) : [];
  const unreadIDs = reminderUnreadIDs(reminders.flatMap(item => item.unreadID ? [item.unreadID] : []), c.appearance.teUpdateRead ? undefined : c.appearance.teUpdateReminder);
  c.openedAlertIDs = c.alerts ? c.openedAlertIDs ?? unreadIDs : null;
  const unreadCount = unreadIDs.length, reminderKey = c.get<HTMLButtonElement>('te-alert');
  const reminderWords = teReminderWords[c.appearance.locale];
  const unreadLabel = unreadCount ? reminderWords.unread.replace('{n}', String(unreadCount)) : reminderWords.none;
  const alertsLabel = print(c, reminderKey, { text: c.text('alerts'), icon: 'alert' }).text;
  if (reminderKey.dataset.locale !== c.appearance.locale) {
    reminderKey.innerHTML = (c.glance ? '' : icon(6)) + alertsLabel + '<i class="te-reminder-lamp" aria-hidden="true"></i>';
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
    const forecast = item.quota?.runOutMinutes != null;
    let sentence = item.text[lang].replace(/。$/, '');
    if (item.failure && unreadableCauseKey(item.failure.code, item.failure.tool)) {
      const { code, tool } = item.failure;
      // Only an expired login is called one: "not signed in" and the other causes keep their own words.
      const template = code === 'login_expired' || code === 'http_401' ? words.signedOut : words.unreadable;
      sentence = template.replace('{name}', item.failure.name[lang]).replace('{cause}', unreadableCause(code, tool)![lang]);
    } else if (item.reserve) {
      const { count, expiresAt } = item.reserve;
      sentence = (count === 1 ? words.reserve : words.reserves).replace('{name}', item.reserve.name[lang])
        .replace('{n}', String(count)).replace('{time}', duration((expiresAt - now) / 60_000));
    } else if (item.announced) {
      // The same time the tape and the calendar place the reset at; a date-only schedule has no time to show.
      const { name: subscription, schedule } = item.announced;
      const at = effectiveAt(schedule)!;
      const when = schedule.precision === 'date' ? teEventMonthDay[locale](new Date(at)) : moment(at);
      sentence = words.announced.replace('{name}', subscription[lang]).replace('{time}', when);
    } else if (name && item.quota) {
      const { window, remaining, resetMinutes, runOutMinutes } = item.quota;
      // D759: a forecast is rounded down to the quarter hour, as the Quota page rounds the same run-out.
      const condition = runOutMinutes !== null ?
        words.runOut.replace('{time}', moment(Math.floor(Math.round(now + runOutMinutes * 60_000) / (HOUR / 4)) * (HOUR / 4))) :
        words.remaining.replace('{pct}', String(Math.round(remaining))) +
          (resetMinutes === null ? '' : words.restore.replace('{time}', duration(resetMinutes)));
      sentence = name + ' ' + condition.replace('{window}', words.windows[window[lang]] ?? window[lang]);
    } else if (name && item.peak && item.at != null) {
      sentence = name + ' ' + (item.at > now ? words.peakSoon.replace('{time}', duration((item.at - now) / 60_000)) : words.peakNow);
      if (item.at > now && item.peak.endsAt !== null) {
        const minutes = Math.floor((item.peak.endsAt - item.at) / 60_000);
        const length = minutes > 0 && minutes < 1440 && minutes % 60 === 0 ?
          words.peakHours.replace('{n}', String(minutes / 60)) : duration(minutes);
        sentence += words.separator + words.peakDuration.replace('{time}', length);
      }
      if (item.peak.tentative) sentence += words.tentative;
    } else if (name && item.failure && item.kind === 'stale' && item.at != null && Number.isFinite(item.at)) {
      // A failure with no short cause keeps the earlier sentence: the age of the reading still shown.
      sentence = name + ' ' + words.stale.replace('{time}', duration((now - item.at) / 60_000));
    }
    const failure = item.readFailure;
    const retry = failure?.cause === 'causeNetwork' || failure?.cause === 'causeSignIn';
    const last = failure && Number.isFinite(failure.lastSuccessfulAt) ?
      `<small>${html(teQuotaWords[locale].lastSuccessful + c.shortTime(failure.lastSuccessfulAt))}</small>` : '';
    // A quota row does not repeat the banked-reset count (item.detail): an expiring reserve has its own row.
    const followup = item.settings ? reminderAction(c, retry ? 'reminder-retry' : 'reminder-settings') : '';
    const tip = item.tip ? ` title="${html(c.local(item.tip))}"` : '';
    return `<li data-level="${item.level}" data-newest="${item === firstUnread}" data-unread="${unread}" data-forecast="${forecast}"${tip}>
      <i aria-hidden="true">${forecast ? '!' : ''}</i><span>${html(sentence)}${last}${followup}</span>${date(item.at)}</li>`;
  }).join('');
}

export function remindersHTML(c: TE, { reminders, unreadCount, unreadLabel }: ReturnType<typeof paintReminderKey>,
  now: number, pending: readonly { name: string }[]) {
  const reminderWords = teReminderWords[c.appearance.locale];
  // A retained reading is a reminder only for a real cause; its age alone is shown beside the reading itself.
  const listed = reminders.filter(item => item.kind !== 'stale' || item.failure);
  const pendingRows = pending.map(tool =>
    `<li data-level="grey"><i aria-hidden="true"></i><span>${html(tool.name)} · ${c.text('waiting')}${reminderAction(c, 'reminder-settings')}</span></li>`).join('');
  const update = c.appearance.teUpdateReminder ? `<li data-level="blue" data-unread="${!c.appearance.teUpdateRead}"><i aria-hidden="true"></i><span>${html(reminderWords.updateAvailable)}</span></li>` : '';
  return `<section data-role="te-reminder-list">${listed.length || pending.length || update ?
    `<h2>${c.text('alerts')} <span class="te-unread-count">${html(unreadCount ? unreadLabel : reminderWords.allRead)}</span>
      <small>${reminderWords.hide}</small></h2>
    <ul class="te-reminders">${update}${reminderRows(c, listed, now)}${pendingRows}</ul>` :
    `<h2><span>${reminderWords.noReminders}</span><small>${reminderWords.hide}</small></h2>`}</section>`;
}
