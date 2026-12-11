// SPDX-License-Identifier: MIT
import type { CautionItem } from '../../caution.js';
import type { CautionMemory } from '../../caution-ack.js';
import { teDuration, teReminderWords } from '../../strings/te.js';
import { escapeHTML as html } from './tape.js';

type Locale = keyof typeof teReminderWords;

export function reminderRows(items: CautionItem[], memory: CautionMemory, locale: Locale, now: number) {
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
