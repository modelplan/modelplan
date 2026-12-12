// SPDX-License-Identifier: MIT
import { cautionItems, readWindows } from '../../../caution.js';
import { teCommonWords } from '../../../strings/te/common.js';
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
  const alertsLabel = c.text('alerts');
  if (reminderKey.dataset.locale !== c.appearance.locale) {
    reminderKey.innerHTML = icon(6) + alertsLabel + '<i class="te-reminder-lamp" aria-hidden="true"></i>';
    reminderKey.dataset.locale = c.appearance.locale;
  }
  reminderKey.setAttribute('aria-label', unreadCount ? `${alertsLabel} · ${unreadLabel}` : alertsLabel);
  reminderKey.dataset.unread = String(unreadCount);
  reminderKey.setAttribute('aria-pressed', String(c.alerts));
  reminderKey.title = c.alerts ? reminderWords.close : unreadLabel;
  return { reminders, unreadCount, unreadLabel };
}

export function remindersHTML(c: TE, { reminders, unreadCount, unreadLabel }: ReturnType<typeof paintReminderKey>,
  pending: readonly { name: string }[]) {
  const newest = c.reminderMemory.peek();
  const reminderWords = teReminderWords[c.appearance.locale];
  return `<section data-role="te-reminder-list">${reminders.length || pending.length ?
      `<h2>${c.text('alerts')} <span class="te-unread-count">${html(unreadCount ? unreadLabel : reminderWords.allRead)}</span>
        <small>${reminderWords.hide}</small></h2>
      <ul class="te-reminders">${reminders.map(item => {
        const followup = item.settings ? `<button type="button" data-act="reminder-settings" class="te-reminder-settings">${teCommonWords[c.appearance.locale].subscriptions}</button>` :
          item.detail ? `<small>${html(c.local(item.detail))}</small>` : '';
        return `<li data-level="${item.level}" data-newest="${item.stable === newest}"${item.tip ? ` title="${html(c.local(item.tip))}"` : ''}>
          <i aria-hidden="true">${item.level === 'blue' ? '◇' : item.level === 'grey' ? '?' : '!'}</i>
          <span>${html(c.local(item.text).replace(/。$/, ''))}${followup}</span></li>`;
      }).join('')}${pending.map(tool => `<li data-level="grey"><i aria-hidden="true"></i><span>${html(tool.name)} · ${c.text('waiting')}</span></li>`).join('')}</ul>` :
      `<h2><span>${reminderWords.noReminders}</span><small>${reminderWords.hide}</small></h2>`}</section>`;
}
