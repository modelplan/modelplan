// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../../../generated/wire.js';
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

export function usageNumber(tokens: number) {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (tokens >= size) return [String(Math.round(tokens * 10 / size) / 10), unit] as const;
  }
  return [String(tokens), ''] as const;
}

export type QuotaUsage = { tokens: number; unit: 'total' | 'output'; usd: number | null };

// D794: Go sums each subscription's usage per range and says whether it was measured; the page only displays it.
// (Cell placement and scoped-window replacement stay in the web until the architecture refactor moves them to Go.)
export function quotaUsageView(data: WireCockpitData | undefined, rows: readonly QuotaRow[], currentDay: boolean, range: CockpitRange) {
  const values = new Map<string, QuotaUsage>();
  const todaySpend = new Map<string, number>();
  // The engine computes all three ranges against the same local day.
  if (!currentDay) return { values, todaySpend };
  const history = data?.history?.coverage === 'local-history' ? data.history : null;
  const verified = new Set(data?.subscriptions.map(sub => sub.subscriptionRef));
  for (const row of rows) {
    if (row.consent || row.account?.subscriptionRef !== row.id || !verified.has(row.id)) continue;
    const usage = history?.subscriptions.find(sub => sub.subscriptionRef === row.id)?.usage;
    if (!usage) continue;
    const selected = range === 'today' ? usage.today : range === '7d' ? usage.recent7d : usage.recent30d;
    if (selected.state === 'measured') values.set(row.id, { tokens: selected.tokens, unit: selected.unit as QuotaUsage['unit'], usd: selected.estimatedUsd ?? null });
    if (usage.today.state === 'measured' && usage.today.estimatedUsd != null) todaySpend.set(row.id, usage.today.estimatedUsd);
  }
  return { values, todaySpend };
}
