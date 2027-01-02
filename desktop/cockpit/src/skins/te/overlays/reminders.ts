// SPDX-License-Identifier: MIT
import { alertsUpdateAvailable, alertsUpdateUnread, alertsViewUpdate } from '../../../../generated/catalogue.js';
import { pagesFor } from '../../../display/pages.js';
import { pendingReminder, type DisplayReminder } from '../../../display/reminders.js';
import { reminderUnreadIDs } from '../../../caution-ack.js';
import { teCommonWords, teFixedKeys } from '../../../strings/te/common.js';
import { teReminderWords } from '../../../strings/te/reminders.js';
import { icon, print } from '../controls.js';
import { leadRow } from '../label.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function paintReminderKey(c: TE, now: number) {
  const reminders = pagesFor(c.model).alerts(c.rows, now, c.redBelow, c.yellowBelow, c.managedSubscriptions, c.appearance.locale, c.shortTime);
  const unreadIDs = reminderUnreadIDs(reminders.flatMap(item => item.unreadID ? [item.unreadID] : []), c.appearance.teUpdateRead ? undefined : c.appearance.teUpdateReminder);
  if (!c.alerts) c.openedAlertIDs = null;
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
  reminderKey.title = c.alerts ? (unreadCount ? reminderWords.close : reminderWords.hide) : unreadLabel;
  return { reminders, unreadCount, unreadLabel };
}

function reminderAction(c: TE, action: 'reminder-settings' | 'reminder-retry') {
  const locale = c.appearance.locale;
  const label = action === 'reminder-retry' ? teReminderWords[locale].retry : teCommonWords[locale].subscriptions;
  const keyName = locale === 'zh-CN' ? `「${label}」` : label;
  return `<button type="button" class="te-reminder-action" data-act="${action}">${html(keyName)}<span aria-hidden="true"> ⏎</span></button>`;
}

function reminderRows(c: TE, items: DisplayReminder[]) {
  const firstUnread = items.find(item => item.unreadID);
  return items.map(item => {
    const { sentence, linkEnd, forecast } = item;
    const unread = item.unreadID !== undefined;
    const last = item.last ? `<small>${html(item.last)}</small>` : '';
    const check = item.formatFailed && c.appearance.teCanUpdate && !c.appearance.teUpdateReminder && !c.updateAvailable;
    const followup = check ?
      `<button type="button" class="te-reminder-action" data-act="update">${html(c.text('checkUpdates'))}</button>` :
      item.action ? reminderAction(c, item.action) : '';
    const tip = item.tip ? ` title="${html(item.tip)}"` : '';
    const date = item.date ? `<time datetime="${item.date.datetime}">${html(item.date.label)}</time>` : '';
    const news = item.news ? ` data-news="${html(item.news)}"` : '';
    const link = linkEnd ? leadRow(item.stable, item.member) : '';
    const lead = item.explicitLink ? html(sentence.slice(0, item.linkStart)) +
      '<span data-lead-action>' + html(sentence.slice(item.linkStart, linkEnd)) + '</span>' : html(sentence.slice(0, linkEnd));
    const text = link ? lead + '<span class="te-lead-mark" aria-hidden="true"></span>' +
      html(sentence.slice(linkEnd)) : html(sentence);
    const record = link && item.unreadID ? ` data-unread-id="${html(item.unreadID)}"` : '';
    return `<li${news}${link}${record} data-level="${item.level}" data-newest="${item === firstUnread}" data-unread="${unread}" data-forecast="${forecast}"${tip}>
      <i aria-hidden="true">${forecast ? '!' : ''}</i><span>${text}${last}${followup}</span>${date}</li>`;
  }).join('');
}

export function remindersHTML(c: TE, { reminders, unreadCount, unreadLabel }: ReturnType<typeof paintReminderKey>,
  _now: number, pending: readonly { name: string }[]) {
  const reminderWords = teReminderWords[c.appearance.locale];
  const pendingRows = pending.map(tool =>
    `<li data-level="grey"><i aria-hidden="true"></i><span>${html(pendingReminder(c.appearance.locale, tool.name))}${reminderAction(c, 'reminder-settings')}</span></li>`).join('');
  const { locale, teUpdateReminder, teUpdateRead, teUpdateVersion, teUpdateSummary, teCanUpdate } = c.appearance;
  const detail = [teUpdateVersion, teUpdateSummary].filter(Boolean).join(' · ');
  const title = alertsUpdateAvailable(locale);
  const spoken = [title, teUpdateVersion, teUpdateSummary, teUpdateRead ? '' : alertsUpdateUnread(locale)]
    .filter(Boolean).join(reminderWords.spokenSeparator);
  const button = teCanUpdate ?
    `<button class="te-reminder-action" data-act="update" type="button">${html(alertsViewUpdate(locale))}</button>` : '';
  const update = teUpdateReminder ? `<li data-update-offer data-level="blue" data-unread="${!teUpdateRead}">
    <i aria-hidden="true"></i><span role="group" aria-label="${html(spoken)}">${html(title)}${detail ? `<small>${html(detail)}</small>` : ''}</span>
    ${button}</li>` : '';
  // The opening batch belongs to the list, even if the lamp changes on a later repaint.
  c.openedAlertIDs ??= reminderUnreadIDs(reminders.flatMap(item => item.unreadID ? [item.unreadID] : []),
    teUpdateRead ? undefined : teUpdateReminder);
  const hint = unreadCount ? reminderWords.close : reminderWords.hide;
  return `<section data-role="te-reminder-list">${reminders.length || pending.length || update ?
    `<h2>${c.text('alerts')} <span class="te-unread-count">${html(unreadCount ? unreadLabel : reminderWords.allRead)}</span>
      <small>${html(hint)}</small></h2>
    ${unreadCount ? `<div class="te-alert-note">${html(reminderWords.newUnread)}</div>` : ''}
    <ul class="te-reminders">${update}${reminderRows(c, reminders)}${pendingRows}</ul>` :
    `<h2><span>${reminderWords.noReminders}</span><small>${reminderWords.hide}</small></h2>`}</section>`;
}
