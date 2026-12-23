// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../../../generated/wire.js';
import { teUsageWords } from '../../strings/te/usage.js';
import type { CockpitRange } from '../../range.js';
import type { QuotaRow } from './quota.js';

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

export type QuotaUsage = { tokens: number; unit: 'total' | 'output' | 'input-output'; usd: number | null; localObserved?: boolean };

// Source-wide count observations use a verified current display binding only.
// They carry no session ownership or complete-range claim.
export function localCountWindows(data: WireCockpitData | undefined, rows: readonly QuotaRow[], selected: QuotaRow | undefined, range: CockpitRange) {
  const refs = new Set(rows.filter(row => !row.consent && row.account?.subscriptionRef === row.id).map(row => row.id));
  const verified = new Set(data?.subscriptions.map(sub => sub.subscriptionRef));
  const key = range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d';
  const sources = data?.history?.coverage === 'local-history' ? data.history.localCounts : undefined;
  return (sources ?? []).filter(source => source.availability === 'ok' || source.availability === 'partial')
    .filter(source => source.subscriptionRef === null ? !selected :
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

/** Adds each subscription's one local count observation where the ledger measured nothing. Quota and Glance share it. */
export function addLocalCounts(values: Map<string, QuotaUsage>, data: WireCockpitData | undefined, rows: readonly QuotaRow[], range: CockpitRange) {
  const windows = localCountWindows(data, rows, undefined, range);
  for (const { source, window } of windows) {
    const ref = source.subscriptionRef;
    if (!ref || values.has(ref) || window.tokens === null || windows.filter(entry => entry.source.subscriptionRef === ref).length !== 1) continue;
    const unit = window.measure === 'reader-total' ? 'total' : window.measure === 'input-output' ? 'input-output' : 'output';
    values.set(ref, { tokens: window.tokens, unit, usd: null, localObserved: true });
  }
}

/** The reader's local-history status is independent of quota consent. */
export function providerHistoryNotice(data: WireCockpitData | undefined, selected: QuotaRow | undefined, locale: keyof typeof teUsageWords): string | undefined {
  if (!selected) return undefined;
  const words = teUsageWords[locale];
  const status = data?.history?.providerHistory?.find(entry => entry.tool === selected.row.id)?.availability;
  switch (status) {
    case 'consent_required': return words.historyConsent;
    case 'not_detected': return words.historyMissing;
    case 'not_supported_yet': return words.historyFormat;
    case 'off': case 'denied': case 'privacy_blocked': return words.historyUnavailable;
    case 'stale': return words.historyPending;
    case 'partial': return words.historyPartial;
    default: return undefined;
  }
}
