// SPDX-License-Identifier: MIT
import { cautionItems, readWindows } from '../../../caution.js';
import { teReminderWords } from '../../../strings/te/reminders.js';
import { icon } from '../controls.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function paintReminderKey(c: TE, now: number) {
  const reminders = c.model ? cautionItems(c.model.data, now, c.redBelow, c.yellowBelow).filter(item => item.topic !== 'advice') : [];
  c.reminderMemory.update(reminders, c.model ? readWindows(c.model.data, now) : new Map(), false);
  const unreadCount = c.reminderMemory.unread(), reminderKey = c.get('te-alert');
  const reminderWords = teReminderWords[c.appearance.locale];
  const unreadLabel = unreadCount ? reminderWords.unread.replace('{n}', String(unreadCount)) : reminderWords.none;
  reminderKey.innerHTML = icon(6) + c.text('alerts') + '<i class="te-reminder-lamp" aria-hidden="true"></i>';
  reminderKey.dataset.unread = String(unreadCount);
  reminderKey.setAttribute('aria-pressed', String(c.alerts));
  reminderKey.title = c.alerts ? reminderWords.close : unreadLabel;
  return { reminders, unreadLabel };
}

export function remindersHTML(c: TE, reminders: ReturnType<typeof paintReminderKey>['reminders'], unreadLabel: string) {
  const newest = c.reminderMemory.peek();
  return `<section data-role="te-reminder-list"><h2>${c.text('alerts')}
      <small>${html(unreadLabel)}</small></h2>${reminders.length ?
      `<ul class="te-reminders">${reminders.map(item =>
        `<li data-level="${item.level}" data-newest="${item.stable === newest}">
          <i aria-hidden="true">${item.level === 'blue' ? '◇' : item.level === 'grey' ? '?' : '!'}</i>
          <span>${html(c.local(item.text).replace(/。$/, ''))}</span></li>`).join('')}</ul>` :
      `<p class="te-muted">${teReminderWords[c.appearance.locale].noReminders}</p>`}</section>`;
}
