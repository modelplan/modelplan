// SPDX-License-Identifier: MIT
import type { WireCockpitCostBucket, WireCockpitData } from '../../../generated/wire.js';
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

const localDate = (at: number, daysBack: number) => {
  const d = new Date(at);
  d.setDate(d.getDate() - daysBack);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

export type QuotaUsage = { tokens: number; unit: 'total' | 'output'; usd: number | null };

export function quotaUsageView(data: WireCockpitData | undefined, rows: readonly QuotaRow[], at: number, range: CockpitRange) {
  const { history, cost, owner } = usageSourceBindings(data, rows);
  const today = localDate(at, 0), from = localDate(at, range === 'today' ? 0 : range === '7d' ? 6 : 29);
  const values = new Map<string, QuotaUsage>();
  const todaySpend = new Map<string, number>();
  const output = new Map<string, number>();
  const pricedToday = new Set<string>();
  const outputToday = new Set<string>();
  const addCost = (row: string, bucket: WireCockpitCostBucket, isToday: boolean) => {
    const count = values.get(row) ?? { tokens: 0, unit: 'total', usd: null };
    count.tokens += bucket.pricedTokens + bucket.unpricedTokens;
    if (bucket.pricedTokens > 0) {
      count.usd = (count.usd ?? 0) + bucket.estimatedUsd;
      if (isToday) todaySpend.set(row, (todaySpend.get(row) ?? 0) + bucket.estimatedUsd);
    }
    values.set(row, count);
  };
  for (const bucket of cost?.daily ?? []) {
    const row = owner(bucket.source);
    if (!row || bucket.at < from || bucket.at > today) continue;
    if (bucket.at === today) pricedToday.add(bucket.source);
    addCost(row, bucket, bucket.at === today);
  }
  for (const bucket of history?.daily ?? []) {
    const row = owner(bucket.source);
    if (!row || bucket.at < from || bucket.at > today) continue;
    if (bucket.at === today) outputToday.add(bucket.source);
    output.set(row, (output.get(row) ?? 0) + bucket.observedOutputTokens);
  }
  if (range === 'today') {
    const date = new Date(at);
    date.setHours(0, 0, 0, 0);
    const midnight = date.getTime();
    const current = (stamp: string) => {
      const time = Date.parse(stamp);
      return time >= midnight && time <= at;
    };
    for (const bucket of cost?.hourly ?? []) {
      const row = owner(bucket.source);
      if (row && !pricedToday.has(bucket.source) && current(bucket.at)) addCost(row, bucket, true);
    }
    for (const bucket of history?.hourly ?? []) {
      const row = owner(bucket.source);
      if (row && !outputToday.has(bucket.source) && current(bucket.at)) {
        output.set(row, (output.get(row) ?? 0) + bucket.observedOutputTokens);
      }
    }
  }
  for (const [ref, tokens] of output) {
    if (!values.has(ref)) values.set(ref, { tokens, unit: 'output', usd: null });
  }
  // Empty data is a measured zero only for a uniquely bound source with history covering the full range.
  if (history?.dailyFrom && history.dailyFrom <= from) {
    for (const source of history.sources) {
      const row = owner(source);
      if (row && !values.has(row)) values.set(row, { tokens: 0, unit: 'total', usd: null });
    }
  }
  return { values, todaySpend };
}
