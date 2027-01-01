// SPDX-License-Identifier: MIT
import { consentWaiting } from '../../generated/catalogue.js';
import { teTourWords } from '../strings/te/tour.js';
import { teCommonWords } from '../strings/te/common.js';
import { teConsentWords } from '../strings/te/consent.js';
import type { QuotaLocation } from '../first-run-detection.js';
import { consentScopesOf } from '../provider-facts.js';
import { PAGE_SIZE, type QuotaRow } from './quota.js';
import type { QuotaContext } from './quota-context.js';

export function pendingTools(c: QuotaContext) {
  const list = c.rows.filter(row => row.consent).map(row => ({
    id: row.row.id, name: c.local(row.row.name), detected: true,
  }));
  return [...list, ...(c.detected ?? []).filter(tool => tool.detected && !tool.historyConsentPending && !c.rows.some(row => row.row.id === tool.id))];
}

export function consentTool(c: QuotaContext) {
  return pendingTools(c).find(tool => c.scope === 'consent:' + tool.id);
}

export function consentSources(c: QuotaContext, tool: string) {
  return c.detected?.find(entry => entry.id === tool && entry.detected)?.quotaSources ?? [];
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

function detectedLocations(c: QuotaContext, tool: string): QuotaLocation[] {
  const detected = c.detected?.find(entry => entry.id === tool && entry.detected);
  return [...new Set([...detected?.quotaSources ?? [], ...detected?.quotaLocations ?? []])];
}

function sourceLabel(c: QuotaContext, tool: string, source: QuotaLocation, compact: boolean) {
  const words = teConsentWords[c.appearance.locale];
  if (source === 'runtime') return words.runtimeSource;
  if (source === 'status') return words.statusSource;
  const login = savedLoginOf(tool);
  if (login?.word) return words[login.word];
  return compact && login?.short ? login.short : login?.file;
}

export function consentLocations(c: QuotaContext, tool: string) {
  return detectedLocations(c, tool).flatMap(location => {
    const label = sourceLabel(c, tool, location, true);
    return label ? [{ title: sourceLabel(c, tool, location, false) ?? label, label }] : [];
  });
}

/** A managed Deck omits consent rows from its list. The unfiltered delivery still carries the verdict. */
export function consentStatus(c: QuotaContext, tool: string, deliveryRows: readonly QuotaRow[] = []) {
  const locations = consentLocations(c, tool);
  const pending = (row: QuotaRow) => row.consent && row.row.id === tool;
  return { locations, waits: locations.length > 0 || c.rows.some(pending) || deliveryRows.some(pending) };
}

export function consentPanel(c: QuotaContext) {
  const tool = consentTool(c);
  if (!tool) {
    const words = teConsentWords[c.appearance.locale];
    const first = pendingTools(c)[c.page * PAGE_SIZE];
    return { kind: 'choose', heading: c.text('consentTitle'), note: words.chooseDeck,
      first: first && { id: first.id, label: words.reviewFirst(first.name) } } as const;
  }
  const sources = c.managedSubscriptions ? [] : consentSources(c, tool.id);
  const locations = sources.length ? sources : detectedLocations(c, tool.id);
  const from = locations.map(source => sourceLabel(c, tool.id, source, false)).filter(Boolean).join(' · ') ||
    teConsentWords[c.appearance.locale].unknownSource;
  const settingsPrimary = !sources.length && !c.managedSubscriptions;
  // #2501: managed subscriptions consent in Settings, so the filled plate names it. It is not the primary: Enter opens nothing.
  const words = teConsentWords[c.appearance.locale];
  return { kind: 'review', heading: tool.name + ' · ' + c.text('consentTitle'), words, from, sources, id: tool.id,
    settingsPrimary, managed: c.managedSubscriptions, manage: c.managedSubscriptions ? words.allowInSettings :
      teCommonWords[c.appearance.locale].subscriptions, later: c.text('notNow') + ' Esc' } as const;
}

export type ConsentPanel = ReturnType<typeof consentPanel>;

export function focusedConsent(c: QuotaContext, covered: boolean) {
  // #2501: when Alerts or More cover the review, keep the key hint here.
  return covered ? c.text('consentHint') : c.managedSubscriptions ? teConsentWords[c.appearance.locale].consentInSettings : '';
}

export function firstRunRows(c: QuotaContext, tools: ReturnType<typeof pendingTools>, deliveryRows: readonly QuotaRow[] = []) {
  const locale = c.appearance.locale, words = teConsentWords[locale];
  // The tour hides the pending plan, but still shows where each tool reads its quota.
  const tour = c.appearance.teTour;
  return {
    rows: tools.map(({ id, name }) => {
      const { locations, waits } = consentStatus(c, id, deliveryRows);
      if (locations.length) return { id, name, locations, status: words.signInFound + (tour ? '' : ' · ' + words.planUnread) };
      if (waits) return { id, name, locations, status: consentWaiting(locale) };
      return { id, name, locations, status: words.unknownSourceShort, title: words.unknownSource };
    }),
    hint: tour && tools.length < PAGE_SIZE ? teTourWords[locale].addHint : '',
  };
}
