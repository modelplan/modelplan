// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teConsentWords } from '../../../strings/te/consent.js';
import { teTourWords } from '../../../strings/te/tour.js';
import { brand } from '../brand.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function pendingTools(c: TE) {
  const list = c.rows.filter(row => row.consent).map(row => ({
    id: row.row.id, name: c.local(row.row.name), detected: true,
  }));
  return [...list, ...c.detected.filter(tool => tool.detected && !c.rows.some(row => row.row.id === tool.id))];
}

export function consentTool(c: TE) {
  return pendingTools(c).find(tool => c.scope === 'consent:' + tool.id);
}

export function consentSources(c: TE, tool: string) {
  return c.detected.find(entry => entry.id === tool && entry.detected)?.quotaSources ?? [];
}

export function sourceDescription(c: TE, tool: string) {
  const sources = consentSources(c, tool);
  return sources.length ? sources.map(source => source === 'runtime' ? teConsentWords[c.appearance.locale].runtimeSource :
    teConsentWords[c.appearance.locale].statusSource).join(' · ') : teConsentWords[c.appearance.locale].readerPath;
}

export function consentPanel(c: TE) {
  const tool = consentTool(c);
  if (!tool) return `<h2>${c.text('consentTitle')}</h2><p>${teConsentWords[c.appearance.locale].chooseOne}</p>`;
  const sources = consentSources(c, tool.id);
  const manage = `<button type="button" class="te-outline" data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  // #1756: Glance has no consent confirmation of its own (the grant needs the Deck in front); its primary key hands
  // the disclosure to the Deck instead, so the shown button always works.
  const confirm = sources.length && c.glance ?
    `<button type="button" data-primary data-act="expand" data-role="consent-to-deck">${teConsentWords[c.appearance.locale].allowInDeck}</button>` :
    sources.length ?
    `<button type="button" data-primary data-act="consent" data-tool="${html(tool.id)}" data-sources="${sources.join(',')}">${teConsentWords[c.appearance.locale].allowRead}</button>` :
    '';
  const later = `<button type="button" class="te-outline" data-act="all">${c.text('notNow')} Esc</button>`;
  return `<h2 data-role="consent-title" tabindex="-1">${html(tool.name)} · ${c.text('consentTitle')}</h2><dl class="te-consent">
      <dt>${teConsentWords[c.appearance.locale].reads}</dt><dd>${[teConsentWords[c.appearance.locale].quotaWindows, teConsentWords[c.appearance.locale].remainingAmounts, teConsentWords[c.appearance.locale].resetTimes].map(item =>
      `<div>${item}</div>`).join('')}</dd>
      <dt>${teConsentWords[c.appearance.locale].from}</dt><dd>${sourceDescription(c, tool.id)}</dd>
      <dt>${teConsentWords[c.appearance.locale].keeps}</dt><dd>${teConsentWords[c.appearance.locale].keepsHint}</dd>
      <dt>${teConsentWords[c.appearance.locale].never}</dt><dd>${teConsentWords[c.appearance.locale].neverHint}</dd>
      </dl>${confirm}${later}${manage}`;
}

/** First run: the detected tools that still wait for consent. */
export function firstRunHTML(c: TE, firstRun: boolean, visiblePending: ReturnType<typeof pendingTools>) {
  const tourFirst = firstRun && c.appearance.teTour;
  const detectedHTML = firstRun ? visiblePending.map(tool => `<div class="te-first-row" role="row">${brand(tool.id, tool.name)}
      <button type="button" data-act="consent-review:${html(tool.id)}">${html(tool.name)}</button>
      <span>${teConsentWords[c.appearance.locale].signInFound}${tourFirst ? '' : ' · ' + teConsentWords[c.appearance.locale].planUnread}<small>${sourceDescription(c, tool.id)}</small></span></div>`).join('') +
    (tourFirst && visiblePending.length < 4 ? `<p class="te-tour-add">${teTourWords[c.appearance.locale].addHint}</p>` : '') : '';
  return detectedHTML;
}
