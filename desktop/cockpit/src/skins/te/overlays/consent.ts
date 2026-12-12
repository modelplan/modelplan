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

const loginFiles = new Map([
  ['codex', '~/.codex/auth.json'],
  ['cursor', '~/Library/Application Support/Cursor/User/globalStorage/state.vscdb'],
  ['gemini', '~/.gemini/oauth_creds.json'],
  ['grok', '~/.grok/auth.json'],
  ['kimi', '~/.kimi-code/credentials/kimi-code.json'],
]);

export function sourceDescription(c: TE, tool: string, compact = false) {
  const direct = consentSources(c, tool);
  const sources = direct.length ? direct : c.detected.find(entry => entry.id === tool && entry.detected)?.quotaLocations ?? [];
  const words = teConsentWords[c.appearance.locale];
  const login = tool === 'claude' ? words.claudeLogin : tool === 'zai' ? words.zcodeLogin :
    compact && tool === 'cursor' ? '~/…/Cursor/User/globalStorage/state.vscdb' : loginFiles.get(tool);
  const labels = sources.map(source => source === 'runtime' ? words.runtimeSource : source === 'status' ? words.statusSource : login);
  return labels.filter(Boolean).join(' · ') || words.unknownSource;
}

export function focusedConsentHTML(c: TE) {
  return `<div class="te-focused-consent" role="row">${c.text('consentHint')}</div>`;
}

export function consentPanel(c: TE) {
  const tool = consentTool(c);
  if (!tool) return `<h2>${c.text('consentTitle')}</h2><p>${teConsentWords[c.appearance.locale].chooseOne}</p>`;
  const sources = consentSources(c, tool.id);
  const manage = `<button type="button" ${sources.length ? 'class="te-outline"' : 'data-primary'} data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}${sources.length ? '' : '<span aria-hidden="true"> ⏎</span>'}</button>`;
  const confirm = sources.length ?
    `<button type="button" data-primary data-act="consent" data-tool="${html(tool.id)}" data-sources="${sources.join(',')}">${teConsentWords[c.appearance.locale].allowRead}</button>` :
    '';
  const later = `<button type="button" class="te-outline" data-act="all">${c.text('notNow')} Esc</button>`;
  const actions = sources.length ? confirm + later + manage : manage + later;
  return `<h2 data-role="consent-title" tabindex="-1">${html(tool.name)} · ${c.text('consentTitle')}</h2><dl class="te-consent">
      <dt>${teConsentWords[c.appearance.locale].reads}</dt><dd>${[teConsentWords[c.appearance.locale].quotaWindows, teConsentWords[c.appearance.locale].remainingAmounts, teConsentWords[c.appearance.locale].resetTimes].map(item =>
      `<div>${item}</div>`).join('')}</dd>
      <dt>${teConsentWords[c.appearance.locale].from}</dt><dd>${html(sourceDescription(c, tool.id))}</dd>
      <dt>${teConsentWords[c.appearance.locale].keeps}</dt><dd>${teConsentWords[c.appearance.locale].keepsHint}</dd>
      <dt>${teConsentWords[c.appearance.locale].never}</dt><dd>${teConsentWords[c.appearance.locale].neverHint}</dd>
      </dl>${actions}`;
}

/** First run: the detected tools that still wait for consent. */
export function firstRunHTML(c: TE, firstRun: boolean, visiblePending: ReturnType<typeof pendingTools>) {
  const tourFirst = firstRun && c.appearance.teTour;
  const detectedHTML = firstRun ? visiblePending.map(tool => {
    const location = html(sourceDescription(c, tool.id, true));
    return `<div class="te-first-row" role="row">${brand(tool.id, tool.name)}
      <button type="button" data-act="consent-review:${html(tool.id)}">${html(tool.name)}</button>
      <span>${teConsentWords[c.appearance.locale].signInFound}${tourFirst ? '' : ' · ' + teConsentWords[c.appearance.locale].planUnread}<small title="${html(sourceDescription(c, tool.id))}">${location}</small></span></div>`;
  }).join('') +
    (tourFirst && visiblePending.length < 4 ? `<p class="te-tour-add">${teTourWords[c.appearance.locale].addHint}</p>` : '') : '';
  return detectedHTML;
}
