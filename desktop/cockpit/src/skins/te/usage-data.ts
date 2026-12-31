// SPDX-License-Identifier: MIT
import { historyWaiting as waitingFor, type historyNotCounted } from '../../display/usage-data.js';
import { teCommonWords } from '../../strings/te/common.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { escapeHTML as html } from './label.js';

export * from '../../display/usage-data.js';

export function historyNoticeHTML({ role, notice, compact }: ReturnType<typeof historyNotCounted>) {
  const short = compact ? ` data-compact="${html(compact)}"` : '';
  return notice && `<span data-role="${role}"${short} title="${html(notice)}">${html(notice)}</span>`;
}

export function historyWaiting(...args: Parameters<typeof waitingFor>) {
  const waiting = waitingFor(...args);
  return { ...waiting, markup: historyNoticeHTML(waiting) };
}

/** A line that cannot hold the names of all its tools says how many they are, never half a name. */
export function fitHistoryNotices(root: HTMLElement) {
  const notices = [...root.querySelectorAll<HTMLElement>('[data-role=te-history-waiting], [data-role=te-usage-not-counted]')];
  for (const line of new Set(notices.map(names => names.parentElement!))) {
    // The line under the Usage chart can hold two of them, so they are measured together.
    const parts = notices.filter(names => names.parentElement === line);
    for (const names of parts) if (names.dataset.compact) names.textContent = names.title;
    for (const names of parts) {
      const width = parts.at(-1)!.getBoundingClientRect().right - parts[0]!.getBoundingClientRect().left;
      // Widths with fractions: a line as wide as its text would round to one less.
      if (names.dataset.compact && width > line.getBoundingClientRect().width + .5) names.textContent = names.dataset.compact;
    }
  }
}

/** "Allow local history in Settings" with the key that goes there; other notices stay plain sentences. */
export function historySettingsOffer(notice: string | undefined, locale: keyof typeof teUsageWords, attributes = ''): string {
  if (notice !== teUsageWords[locale].historyConsent) return '';
  return historySettingsHTML(notice, locale, attributes);
}

export function historySettingsHTML(notice: string, locale: keyof typeof teUsageWords, attributes = '') {
  return `<div class="te-focused-consent"${attributes}><p class="te-muted">${notice}</p><button type="button" class="te-outline" data-glass-stop data-act="subscriptions">${teCommonWords[locale].subscriptions}</button></div>`;
}
