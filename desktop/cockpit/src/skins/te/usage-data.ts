// SPDX-License-Identifier: MIT
import { providerCatalogue } from '../../../generated/providers.js';
import type { WireCockpitData } from '../../../generated/wire.js';
import { teCommonWords } from '../../strings/te/common.js';
import { teHomeQuotaWords } from '../../strings/te/quota.js';
import { teUsageWords } from '../../strings/te/usage.js';
import type { CockpitRange } from '../../range.js';
import type { QuotaRow } from './quota.js';
import { escapeHTML as html } from './label.js';

export function usageSourceBindings(data: WireCockpitData | undefined, rows: readonly QuotaRow[]) {
  const history = data?.history?.coverage === 'local-history' ? data.history : null;
  const cost = history?.cost?.basis === 'api-list-price' && history.cost.currency === 'USD' ? history.cost : null;
  const verified = new Set(data?.subscriptions.map(sub => sub.subscriptionRef));
  const members = new Set(rows.filter(row => !row.consent && row.account?.subscriptionRef === row.id && verified.has(row.id)).map(row => row.id));
  const owners = new Map<string, string | null>();
  for (const binding of history?.subscriptions ?? []) {
    if (!verified.has(binding.subscriptionRef)) continue;
    for (const { source } of binding.sources) {
      if (!owners.has(source)) owners.set(source, binding.subscriptionRef);
      else if (owners.get(source) !== binding.subscriptionRef) owners.set(source, null);
    }
  }
  const owner = (source: string) => {
    const ref = owners.get(source);
    return ref && members.has(ref) ? ref : null;
  };
  return { history, cost, owner };
}

export function usageModelRows({ cost }: ReturnType<typeof usageSourceBindings>, range: CockpitRange) {
  return cost?.models[range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d'] ?? [];
}

export function subscriptionUsageModelRows(bindings: ReturnType<typeof usageSourceBindings>, range: CockpitRange, ref: string) {
  return usageModelRows(bindings, range).filter(entry => entry.model !== 'unknown' && bindings.owner(entry.source) === ref);
}

/** Q16: under 1000 the plain count; above it K, M or B with one decimal and no trailing .0. A value that rounds to 1000K is written 1M. */
export function usageNumber(tokens: number) {
  const units = [[1e3, 'K'], [1e6, 'M'], [1e9, 'B']] as const;
  if (tokens < 1e3) return [String(tokens), ''] as const;
  let index = tokens >= 1e9 ? 2 : tokens >= 1e6 ? 1 : 0;
  let value = Math.round(tokens * 10 / units[index][0]) / 10;
  if (value >= 1000 && index < 2) { index += 1; value = Math.round(tokens * 10 / units[index][0]) / 10; }
  return [String(value), units[index][1]] as const;
}

/** `used`: use was observed although the figure shown is zero (input without output), so it is not an unused range. */
export type QuotaUsage = { tokens: number; unit: 'total' | 'output' | 'input-output'; usd: number | null; used?: true; localObserved?: boolean; partial?: boolean };

// Source-wide count observations use a verified current display binding only.
// They carry no session ownership or complete-range claim.
export function localCountWindows(data: WireCockpitData | undefined, rows: readonly QuotaRow[], selected: QuotaRow | undefined, range: CockpitRange) {
  const refs = new Set(rows.filter(row => !row.consent && row.account?.subscriptionRef === row.id).map(row => row.id));
  const verified = new Set(data?.subscriptions.map(sub => sub.subscriptionRef));
  const key = range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d';
  const sources = data?.history?.coverage === 'local-history' ? data.history.localCounts : undefined;
  // The selected list has already been narrowed. Check the original tool
  // row, including hidden accounts, before showing a machine-wide count.
  const tool = selected?.row?.id;
  const accounts = data?.projection?.rows.filter(row => row.id === tool).flatMap(row => row.accounts);
  const soleTool = selected?.account && !selected.consent && (accounts ?? selected.row?.accounts)?.length === 1 &&
    !data?.subscriptions.some(sub => sub.subscriptionRef !== selected.account?.subscriptionRef &&
      sub.accounts?.some(account => account.tool === tool));
  const toolSources: readonly string[] = soleTool ?
    providerCatalogue.providers.find(provider => provider.id === tool)?.countSources ?? [] : [];
  return (sources ?? []).filter(source => source.availability === 'ok' || source.availability === 'partial')
    .filter(source => source.subscriptionRef === null ? !selected || toolSources.includes(source.source) :
      refs.has(source.subscriptionRef) && verified.has(source.subscriptionRef) && (!selected || selected.id === source.subscriptionRef))
    .map(source => ({ source, window: source[key] }))
    .filter(({ window }) => window.tokens !== null &&
      (window.measure === 'reader-total' || window.measure === 'input-output' || window.measure === 'output'));
}

export function localCountUnit(measure: string, locale: keyof typeof teUsageWords) {
  const words = teUsageWords[locale];
  return measure === 'reader-total' ? words.reportedTotal : measure === 'input-output' ? words.inputOutput : words.output;
}

// D794: Go sums each subscription's usage per range and says whether it was measured; the page only displays it.
// (Cell placement and scoped-window replacement stay in the web until the architecture refactor moves them to Go.)
export function quotaUsageView(data: WireCockpitData | undefined, rows: readonly QuotaRow[], currentDay: boolean, range: CockpitRange, keepOldDays = false) {
  const values = new Map<string, QuotaUsage>();
  const todaySpend = new Map<string, number>();
  // The engine computes all three ranges against the same local day. After local midnight the day's own figures are gone at once
  // (Q20); the Full Panel's 7 and 30 day columns may keep the last delivery, which the page labels "as of" its date.
  if (!currentDay && !(keepOldDays && range !== 'today')) return { values, todaySpend };
  const history = data?.history?.coverage === 'local-history' ? data.history : null;
  const verified = new Set(data?.subscriptions.map(sub => sub.subscriptionRef));
  for (const row of rows) {
    if (row.consent || row.account?.subscriptionRef !== row.id || !verified.has(row.id)) continue;
    const usage = history?.subscriptions.find(sub => sub.subscriptionRef === row.id)?.usage;
    if (!usage) continue;
    const selected = range === 'today' ? usage.today : range === '7d' ? usage.recent7d : usage.recent30d;
    if (selected.state === 'measured') values.set(row.id, { tokens: selected.tokens, unit: selected.unit as QuotaUsage['unit'], usd: selected.estimatedUsd ?? null });
    if (currentDay && usage.today.state === 'measured' && usage.today.estimatedUsd != null) todaySpend.set(row.id, usage.today.estimatedUsd);
  }
  return { values, todaySpend };
}

/** Adds each subscription's one local count observation where the ledger measured nothing. */
export function addLocalCounts(values: Map<string, QuotaUsage>, data: WireCockpitData | undefined, rows: readonly QuotaRow[], range: CockpitRange) {
  const windows = localCountWindows(data, rows, undefined, range);
  for (const { source, window } of windows) {
    const ref = source.subscriptionRef;
    if (!ref || values.has(ref) || window.tokens === null || windows.filter(entry => entry.source.subscriptionRef === ref).length !== 1) continue;
    const unit = window.measure === 'reader-total' ? 'total' : window.measure === 'input-output' ? 'input-output' : 'output';
    values.set(ref, { tokens: window.tokens, unit, usd: null, localObserved: true, partial: source.availability === 'partial' });
  }
}

/** Only a known provider without a history source gets the vendor caption. */
export function vendorDoesNotReportUsage(row: QuotaRow) {
  const provider = providerCatalogue.providers.find(provider => provider.id === row.row.id);
  return !!provider && provider.historySources.length === 0 && provider.countSources.length === 0;
}

/** The tools whose local history still waits for permission: until then All has no count to call zero. */
export function historyWaiting(data: WireCockpitData | undefined, rows: readonly QuotaRow[], locale: keyof typeof teUsageWords,
    detected: readonly { id: string; name: string; historyConsentPending?: boolean }[] = []) {
  const tools = new Set([
    ...(data?.history?.providerHistory ?? []).filter(entry => entry.availability === 'consent_required').map(entry => entry.tool),
    ...detected.filter(tool => tool.historyConsentPending).map(tool => tool.id),
  ]);
  const names = [...tools].map(id => rows.find(row => row.row.id === id)?.row.name[locale === 'en' ? 'en' : 'zh'] ??
    detected.find(tool => tool.id === id)?.name ?? id);
  return { tools, ...toolsNotice('te-history-waiting', names, teUsageWords[locale].historyNotAllowedFor, teUsageWords[locale].historyNotAllowedCount, locale) };
}

/** #2991: one of these tools' local usage was not fully read, so an empty total is no proof that nothing was recorded. */
export function historyUnread(data: WireCockpitData | undefined, rows: readonly QuotaRow[]) {
  return rows.some(row => ['partial', 'stale', 'denied', 'not_supported_yet', 'off', 'privacy_blocked'].includes(historyState(data, row) ?? ''));
}

/** #2991: the tools of these rows whose records exist but are left out of the totals. */
export function historyNotCounted(data: WireCockpitData | undefined, rows: readonly QuotaRow[], locale: keyof typeof teUsageWords) {
  const names = new Map(rows.filter(row => !row.consent && historyState(data, row) === 'not_counted')
    .map(row => [row.row.id, row.row.name[locale === 'en' ? 'en' : 'zh']]));
  const words = teUsageWords[locale];
  return toolsNotice('te-usage-not-counted', [...names.values()], words.notCountedFor, names.size === 1 ? words.notCountedOne : words.notCountedCount, locale, 1);
}

function toolsNotice(role: string, names: readonly string[], named: string, counted: string, locale: keyof typeof teUsageWords, compactFrom = 2) {
  const notice = names.length ? named.replace('{tools}', names.join(teUsageWords[locale].listSeparator)) : '';
  // More names than fit give way to their number (fitHistoryNotices); the title keeps every name.
  const short = names.length >= compactFrom ? ` data-compact="${html(counted.replace('{n}', String(names.length)))}"` : '';
  const markup = notice && `<span data-role="${role}"${short} title="${html(notice)}">${html(notice)}</span>`;
  return { notice, markup };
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

const historyState = (data: WireCockpitData | undefined, row: QuotaRow) =>
  data?.history?.providerHistory?.find(entry => entry.tool === row.row.id)?.availability;

/** The vendor caption: the engine's own state decides (#2991); an engine that names none leaves it to the catalogue (#2590). */
export const noUsageSource = (data: WireCockpitData | undefined, row: QuotaRow) => {
  const state = historyState(data, row);
  return state ? state === 'not_offered' : vendorDoesNotReportUsage(row);
};

/** The reader's local-history status is independent of quota consent. */
export function providerHistoryNotice(data: WireCockpitData | undefined, selected: QuotaRow | undefined, locale: keyof typeof teUsageWords): string | undefined {
  if (!selected) return undefined;
  const words = teUsageWords[locale];
  switch (historyState(data, selected)) {
    case 'consent_required': return words.historyConsent;
    case 'not_detected': return words.historyMissing;
    case 'not_supported_yet': return words.historyFormat;
    case 'off': case 'denied': case 'privacy_blocked': return words.historyUnavailable;
    case 'stale': return words.historyPending;
    case 'partial': return words.historyPartial;
    case 'empty': return words.historyEmpty;
    case 'not_counted': return words.historyNotCounted;
    case 'not_offered': return words.historyNotOffered;
    default: return undefined;
  }
}

/** #2991: a subscription without a figure says what the engine knows of its tool's local usage, in two short lines and a whole
 *  sentence. Undefined when the engine names no state, because the tool's figures come from the totals themselves. */
export function missingUsageWords(data: WireCockpitData | undefined, row: QuotaRow, locale: keyof typeof teUsageWords) {
  const title = providerHistoryNotice(data, row, locale);
  if (!title) return undefined;
  const words = teUsageWords[locale], home = teHomeQuotaWords[locale];
  const lines = (short: string, detail: string) => ({ short, detail, title });
  switch (historyState(data, row)) {
    case 'consent_required': return lines(words.notAllowed, home.allowInSettings);
    case 'empty': return lines(words.noRecord, home.readEmpty);
    case 'not_counted': return lines(words.notCounted, home.recordsExist);
    case 'not_offered': return lines(words.notProvided, home.noUsageSource);
    case 'not_detected': return lines(words.noRecord, home.historyNotFound);
    case 'not_supported_yet': return lines(words.cannotRead, home.formatUnknown);
    // An incomplete read is no proof that there is no record.
    case 'partial': return lines(words.incomplete, '');
    case 'off': case 'privacy_blocked': return lines(words.off, '');
    case 'stale': return lines(words.pending, '');
    default: return lines(words.cannotRead, '');
  }
}

/** "Allow local history in Settings" with the key that goes there; other notices stay plain sentences. */
export function historySettingsOffer(notice: string | undefined, locale: keyof typeof teUsageWords, attributes = ''): string {
  if (notice !== teUsageWords[locale].historyConsent) return '';
  return `<div class="te-focused-consent"${attributes}><p class="te-muted">${notice}</p><button type="button" class="te-outline" data-act="subscriptions">${teCommonWords[locale].subscriptions}</button></div>`;
}
