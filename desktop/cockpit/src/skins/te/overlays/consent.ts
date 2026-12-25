// SPDX-License-Identifier: MIT
import { nameHTML } from '../label.js';
import { teCommonWords } from '../../../strings/te/common.js';
import { teFirstRunWords } from '../../../strings/te/first-run.js';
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

/** consent-later of the Glance state table (D943): a tool waits while another is allowed, so the Glance lists no waiting one,
 * whether or not the allowed one has a column at this moment. A declared plan is no tool. */
export function laterConsent(c: TE) {
  const rows = (c.glance ? c.model?.data.projection.rows : undefined)?.filter(row => row.kind === 'tool') ?? [];
  const allowed = rows.filter(row => ['allowed', 'implicit', 'not_required', 'retired'].includes(row.consent));
  return allowed.length > 0 && (allowed.length < rows.length ||
    c.detected.some(tool => tool.detected && !rows.some(row => row.id === tool.id)));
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
  const labels = detectedLocations(c, tool).map(location => {
    const label = sourceLabel(c, tool, location, true);
    return label ? `<small title="${html(sourceLabel(c, tool, location, false) ?? label)}">${html(label)}</small>` : '';
  });
  const words = teConsentWords[c.appearance.locale];
  // The short form fits the Glance row (one 11 pt line, no ellipsis); the full sentence stays in the tooltip and the consent panel.
  return labels.join('') || `<small title="${html(words.unknownSource)}">${words.unknownSourceShort}</small>`;
}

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
    // The Glance says the state table's one line under the waiting rows (consent-first-run).
    if (c.glance) {
      const count = pendingTools(c).length, lines = teFirstRunWords[c.appearance.locale];
      return `<h2>${count === 1 ? lines.glanceAskOne : lines.glanceAsk.replace('{n}', String(count))}</h2>`;
    }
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
  const plate = settingsPrimary ? ' data-primary' : c.managedSubscriptions ? '' : ' class="te-outline"';
  const manage = `<button type="button"${plate} data-act="subscriptions">${c.managedSubscriptions ? teConsentWords[c.appearance.locale].allowInSettings :
    teCommonWords[c.appearance.locale].subscriptions}${settingsPrimary ? '<span aria-hidden="true"> ⏎</span>' : ''}</button>`;
  // #1756: Glance has no consent confirmation of its own (the grant needs the Deck in front); its primary key hands
  // the disclosure to the Deck instead, so the shown button always works.
  const confirm = sources.length && c.glance ?
    `<button type="button" data-primary data-act="consent-to-deck" data-role="consent-to-deck" data-tool="${html(tool.id)}">${teConsentWords[c.appearance.locale].allowInDeck}</button>` :
    sources.length ?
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

/** First run: the detected tools that still wait for consent. */
export function firstRunHTML(c: TE, firstRun: boolean, visiblePending: ReturnType<typeof pendingTools>) {
  if (!firstRun) return '';
  const tourFirst = c.appearance.teTour;
  const rows = visiblePending.map((tool, index) => {
    const key = c.glance ? '' : ` data-lcd-key="${index}"`;
    return `<div class="te-first-row" role="row"${key}>${key ? '<i class="te-home-tick" data-role="quota-home-tick" aria-hidden="true"></i>' : ''}${brand(tool.id, tool.name)}
      <button type="button" data-act="consent-review:${html(tool.id)}">${nameHTML(tool.name)}</button>
      <span>${teConsentWords[c.appearance.locale].signInFound}${c.glance ? '' : (tourFirst ? '' : ' · ' + teConsentWords[c.appearance.locale].planUnread) + consentLocationsHTML(c, tool.id)}</span></div>`;
  }).join('');
  return rows + (tourFirst && visiblePending.length < 4 ? `<p class="te-tour-add">${teTourWords[c.appearance.locale].addHint}</p>` : '');
}

export function historyConsentOffer(c: TE, tool: string | undefined): string {
  if (!tool || c.glance || !c.detected.some(entry => entry.id === tool && entry.historyConsentPending)) return '';
  const words = teConsentWords[c.appearance.locale];
  return `<div class="te-focused-consent"><p>${words.historyNotAllowed}</p><button type="button" class="te-outline" data-act="history-consent">${words.allowHistory}</button></div>`;
}
