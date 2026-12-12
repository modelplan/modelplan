// SPDX-License-Identifier: MIT
import { cautionItems, readWindows, type CautionItem } from '../../../caution.js';
import type { CautionMemory } from '../../../caution-ack.js';
import { teDuration } from '../../../strings/te/common.js';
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
  return { reminders, unreadCount, unreadLabel };
}

type Locale = keyof typeof teReminderWords;

function reminderRows(items: CautionItem[], memory: CautionMemory, locale: Locale, now: number) {
  const words = teReminderWords[locale];
  const newest = memory.peek();
  const lang = locale === 'en' ? 'en' : 'zh';
  const duration = (minutes: number) => teDuration(locale, Math.max(0, Math.floor(minutes)));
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
  return `<ul class="te-reminders">${items.map(item => {
    const name = item.who?.[lang];
    const unread = memory.isUnread(item.stable);
    const forecast = item.quota?.runOutMinutes != null;
    let sentence = item.text[lang].replace(/。$/, '');
    if (name && item.quota) {
      const { window, remaining, resetMinutes, runOutMinutes } = item.quota;
      const condition = runOutMinutes !== null ? words.runOut.replace('{time}', duration(runOutMinutes)) :
        words.remaining.replace('{pct}', String(Math.round(remaining)));
      sentence = name + ' ' + condition.replace('{window}', window[lang]) +
        (resetMinutes === null ? '' : words.separator + words.restore.replace('{time}', duration(resetMinutes)));
    } else if (name && item.peak && item.at != null) {
      sentence = name + ' ' + (item.at > now ? words.peakSoon.replace('{time}', duration((item.at - now) / 60_000)) : words.peakNow);
      if (item.at > now && item.peak.endsAt !== null) {
        const minutes = Math.floor((item.peak.endsAt - item.at) / 60_000);
        const length = minutes > 0 && minutes < 1440 && minutes % 60 === 0 ?
          words.peakHours.replace('{n}', String(minutes / 60)) : duration(minutes);
        sentence += words.separator + words.peakDuration.replace('{time}', length);
      }
      if (item.peak.tentative) sentence += words.tentative;
    } else if (name && item.kind === 'stale' && item.at != null && Number.isFinite(item.at)) {
      sentence = name + ' ' + words.stale.replace('{time}', duration((now - item.at) / 60_000));
    }
    return `<li data-level="${item.level}" data-newest="${item.stable === newest}" data-unread="${unread}" data-forecast="${forecast}">
      <i aria-hidden="true">${forecast ? '!' : ''}</i><span>${html(sentence)}</span>${date(item.at)}</li>`;
  }).join('')}</ul>`;
}

export function remindersHTML(c: TE, { reminders, unreadCount, unreadLabel }: ReturnType<typeof paintReminderKey>, now: number) {
  const reminderWords = teReminderWords[c.appearance.locale];
  return `<section data-role="te-reminder-list">${reminders.length ?
    `<h2>${c.text('alerts')}${unreadCount ? ` <span class="te-unread-count">${html(unreadLabel)}</span>` : ''}
      <small>${reminderWords.hide}</small></h2>${reminderRows(reminders, c.reminderMemory, c.appearance.locale, now)}` :
    `<h2><span>${reminderWords.noReminders}</span><small>${reminderWords.hide}</small></h2>`}</section>`;
}
