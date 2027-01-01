// SPDX-License-Identifier: MIT
import { nameHTML } from '../label.js';
import { teConsentWords } from '../../../strings/te/consent.js';
import { brand } from '../brand.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

import { focusedConsent, firstRunRows, consentLocations, consentPanel as projectConsent, pendingTools, type ConsentPanel } from '../../../display/quota-consent.js';
export { pendingTools, consentTool, consentSources, savedLoginOf } from '../../../display/quota-consent.js';

export function locationsHTML(labels: ReturnType<typeof consentLocations>) {
  return labels.map(({ title, label }) => `<small title="${html(title)}">${html(label)}</small>`).join('');
}

export function consentLocationsHTML(c: TE, tool: string) {
  return locationsHTML(consentLocations(c, tool));
}

export function focusedConsentHTML(c: TE) {
  const line = focusedConsent(c, !!(c.alerts || c.more));
  return line && `<div class="te-focused-consent" role="row">${line}</div>`;
}

export function consentPanel(c: TE) {
  return renderConsent(projectConsent(c));
}

export function renderConsent(panel: ConsentPanel) {
  if (panel.kind === 'choose') {
    const { first } = panel;
    const primary = !first ? '' : `<button type="button" data-primary data-act="consent-disclosure:${html(first.id)}">${html(first.label)}</button>`;
    return `<h2>${panel.heading}</h2><p>${panel.note}</p>${primary}`;
  }
  const { words, sources, from, settingsPrimary, managed, id } = panel;
  const plate = settingsPrimary ? ' data-primary' : managed ? ' data-glass-stop' : ' class="te-outline"';
  const manage = `<button type="button"${plate} data-act="subscriptions">${panel.manage}${settingsPrimary ? '<span aria-hidden="true"> ⏎</span>' : ''}</button>`;
  const confirm = sources.length ?
    `<button type="button" data-primary data-act="consent" data-tool="${html(id)}" data-sources="${sources.join(',')}">${words.allowRead}</button>` : '';
  const later = `<button type="button" class="te-outline" data-act="all">${panel.later}</button>`;
  const actions = sources.length ? confirm + later + manage : manage + later;
  return `<h2 data-role="consent-title" tabindex="-1">${nameHTML(panel.heading)}</h2><dl class="te-consent">
      <dt>${words.reads}</dt><dd>${[words.quotaWindows, words.remainingAmounts, words.resetTimes].map(item =>
      `<div>${item}</div>`).join('')}</dd>
      <dt>${words.from}</dt><dd>${html(from)}</dd>
      <dt>${words.keeps}</dt><dd>${words.keepsHint}</dd>
      <dt>${words.never}</dt><dd>${words.neverHint}</dd>
      </dl>${actions}`;
}

/** First run: the detected tools that still wait for consent. */
export function firstRunHTML(c: TE, firstRun: boolean, visiblePending: ReturnType<typeof pendingTools>) {
  if (!firstRun) return '';
  const view = firstRunRows(c, visiblePending, c.model?.quota(false, 'all').rows);
  const rows = view.rows.map((tool, index) => {
    const status = tool.title ? `<span title="${html(tool.title)}">${html(tool.status)}</span>` : tool.status;
    return `<div class="te-first-row" role="row" data-lcd-key="${index}"><i class="te-home-tick" data-role="quota-home-tick" aria-hidden="true"></i>${brand(tool.id, tool.name)}
      <button type="button" data-act="consent-review:${html(tool.id)}">${nameHTML(tool.name)}</button>
      <span>${status}${locationsHTML(tool.locations)}</span></div>`;
  }).join('');
  return rows + (view.hint ? `<p class="te-tour-add">${view.hint}</p>` : '');
}

export function historyConsentHTML(locale: keyof typeof teConsentWords) {
  const words = teConsentWords[locale];
  return `<div class="te-focused-consent"><p>${words.historyNotAllowed}</p><button type="button" class="te-outline" data-primary data-act="history-consent">${words.allowHistory}</button></div>`;
}
