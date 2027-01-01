// SPDX-License-Identifier: MIT
import { consentWaiting } from '../../../../generated/catalogue.js';
import { nameHTML } from '../label.js';
import { teCommonWords } from '../../../strings/te/common.js';
import { teConsentWords } from '../../../strings/te/consent.js';
import { teTourWords } from '../../../strings/te/tour.js';
import type { QuotaLocation } from '../../../first-run-detection.js';
import { brand } from '../brand.js';
import { consentScopesOf } from '../../../provider-facts.js';
import { PAGE_SIZE } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function pendingTools(c: TE) {
  const list = c.rows.filter(row => row.consent).map(row => ({
    id: row.row.id, name: c.local(row.row.name), detected: true,
  }));
  return [...list, ...c.detected.filter(tool => tool.detected && !tool.historyConsentPending && !c.rows.some(row => row.row.id === tool.id))];
}

export function consentTool(c: TE) {
  return pendingTools(c).find(tool => c.scope === 'consent:' + tool.id);
}

export function consentSources(c: TE, tool: string) {
  return c.detected.find(entry => entry.id === tool && entry.detected)?.quotaSources ?? [];
}

// The saved sign-in each tool reads, by the consent scope its descriptor declares: a word, or a file path.
const loginSources = new Map<string, { word?: 'claudeLogin' | 'zcodeLogin'; file?: string; short?: string }>([
  ['claude.account_usage.saved_login', { word: 'claudeLogin' }],
  ['codex.account_usage.saved_login', { file: '~/.codex/auth.json' }],
  ['cursor.account_usage.saved_login', { file: '~/Library/Application Support/Cursor/User/globalStorage/state.vscdb',
    short: '~/…/Cursor/User/globalStorage/state.vscdb' }],
  ['gemini.account_usage.saved_login', { file: '~/.gemini/oauth_creds.json' }],
  ['grok.account_usage.saved_login', { file: '~/.grok/auth.json' }],
  ['kimi.account_usage.saved_login', { file: '~/.kimi-code/credentials/kimi-code.json' }],
  ['zai.account_usage.saved_login', { word: 'zcodeLogin' }],
]);

/** The saved sign-in this tool reads; none for a tool that is read through a local interface only. */
export const savedLoginOf = (tool: string) => consentScopesOf(tool).map(scope => loginSources.get(scope)).find(entry => entry !== undefined);

function detectedLocations(c: TE, tool: string): QuotaLocation[] {
  const detected = c.detected.find(entry => entry.id === tool && entry.detected);
  return [...new Set([...detected?.quotaSources ?? [], ...detected?.quotaLocations ?? []])];
}

function sourceLabel(c: TE, tool: string, source: QuotaLocation, compact: boolean) {
  const words = teConsentWords[c.appearance.locale];
  if (source === 'runtime') return words.runtimeSource;
  if (source === 'status') return words.statusSource;
  const login = savedLoginOf(tool);
  if (login?.word) return words[login.word];
  return compact && login?.short ? login.short : login?.file;
}

export function consentLocationsHTML(c: TE, tool: string) {
  return detectedLocations(c, tool).map(location => {
    const label = sourceLabel(c, tool, location, true);
    return label ? `<small title="${html(sourceLabel(c, tool, location, false) ?? label)}">${html(label)}</small>` : '';
  }).join('');
}

/** The engine reports this tool's consent as pending. A Deck that manages its subscriptions keeps that row out of its list,
 *  so the delivery is asked too. */
function consentPending(c: TE, tool: string) {
  const waits = (row: TE['rows'][number]) => row.consent && row.row.id === tool;
  return c.rows.some(waits) || !!c.model?.quota(false, 'all').rows.some(waits);
}

/** Whether this tool's row says that it waits for consent: it names a reading place, or the engine reports it (CR-4503a). */
export const rowWaits = (c: TE, tool: string) => !!consentLocationsHTML(c, tool) || consentPending(c, tool);

export function focusedConsentHTML(c: TE) {
  const words = teConsentWords[c.appearance.locale];
  // #2501: with the review open below there is nothing to add; Alerts and More cover it, so the key hint stays there.
  const line = c.alerts || c.more ? c.text('consentHint') : c.managedSubscriptions ? words.consentInSettings : '';
  return line && `<div class="te-focused-consent" role="row">${line}</div>`;
}

export function consentPanel(c: TE) {
  const tool = consentTool(c);
  if (!tool) {
    const words = teConsentWords[c.appearance.locale];
    const first = pendingTools(c)[c.page * PAGE_SIZE];
    const primary = !first ? '' : `<button type="button" data-primary data-act="consent-disclosure:${html(first.id)}">${html(words.reviewFirst(first.name))}</button>`;
    return `<h2>${c.text('consentTitle')}</h2><p>${words.chooseDeck}</p>${primary}`;
  }
  const sources = c.managedSubscriptions ? [] : consentSources(c, tool.id);
  const locations = sources.length ? sources : detectedLocations(c, tool.id);
  const from = locations.map(source => sourceLabel(c, tool.id, source, false)).filter(Boolean).join(' · ') ||
    teConsentWords[c.appearance.locale].unknownSource;
  const settingsPrimary = !sources.length && !c.managedSubscriptions;
  // #2501: managed subscriptions consent in Settings, so the filled plate names it. It is not the primary: Enter opens nothing.
  const plate = settingsPrimary ? ' data-primary' : c.managedSubscriptions ? ' data-glass-stop' : ' class="te-outline"';
  const manage = `<button type="button"${plate} data-act="subscriptions">${c.managedSubscriptions ? teConsentWords[c.appearance.locale].allowInSettings :
    teCommonWords[c.appearance.locale].subscriptions}${settingsPrimary ? '<span aria-hidden="true"> ⏎</span>' : ''}</button>`;
  const confirm = sources.length ?
    `<button type="button" data-primary data-act="consent" data-tool="${html(tool.id)}" data-sources="${sources.join(',')}">${teConsentWords[c.appearance.locale].allowRead}</button>` :
    '';
  const later = `<button type="button" class="te-outline" data-act="all">${c.text('notNow')} Esc</button>`;
  const actions = sources.length ? confirm + later + manage : manage + later;
  return `<h2 data-role="consent-title" tabindex="-1">${nameHTML(tool.name + ' · ' + c.text('consentTitle'))}</h2><dl class="te-consent">
      <dt>${teConsentWords[c.appearance.locale].reads}</dt><dd>${[teConsentWords[c.appearance.locale].quotaWindows, teConsentWords[c.appearance.locale].remainingAmounts, teConsentWords[c.appearance.locale].resetTimes].map(item =>
      `<div>${item}</div>`).join('')}</dd>
      <dt>${teConsentWords[c.appearance.locale].from}</dt><dd>${html(from)}</dd>
      <dt>${teConsentWords[c.appearance.locale].keeps}</dt><dd>${teConsentWords[c.appearance.locale].keepsHint}</dd>
      <dt>${teConsentWords[c.appearance.locale].never}</dt><dd>${teConsentWords[c.appearance.locale].neverHint}</dd>
      </dl>${actions}`;
}

/** Without a reading place the row holds one phrase alone, in the row's own text, also during the tour (CR-4503a). */
function firstRunBanner(c: TE, tool: string) {
  const words = teConsentWords[c.appearance.locale];
  const locations = consentLocationsHTML(c, tool);
  if (locations) return words.signInFound + (c.appearance.teTour ? '' : ' · ' + words.planUnread) + locations;
  // The short form fits a row; the full sentence stays in the tooltip and the consent panel.
  return rowWaits(c, tool) ? consentWaiting(c.appearance.locale) : `<span title="${html(words.unknownSource)}">${words.unknownSourceShort}</span>`;
}

/** First run: the detected tools that still wait for consent. */
export function firstRunHTML(c: TE, firstRun: boolean, visiblePending: ReturnType<typeof pendingTools>) {
  if (!firstRun) return '';
  const tourFirst = c.appearance.teTour;
  const rows = visiblePending.map((tool, index) => {
    return `<div class="te-first-row" role="row" data-lcd-key="${index}"><i class="te-home-tick" data-role="quota-home-tick" aria-hidden="true"></i>${brand(tool.id, tool.name)}
      <button type="button" data-act="consent-review:${html(tool.id)}">${nameHTML(tool.name)}</button>
      <span>${firstRunBanner(c, tool.id)}</span></div>`;
  }).join('');
  return rows + (tourFirst && visiblePending.length < 4 ? `<p class="te-tour-add">${teTourWords[c.appearance.locale].addHint}</p>` : '');
}

export function historyConsentHTML(locale: keyof typeof teConsentWords) {
  const words = teConsentWords[locale];
  return `<div class="te-focused-consent"><p>${words.historyNotAllowed}</p><button type="button" class="te-outline" data-primary data-act="history-consent">${words.allowHistory}</button></div>`;
}
