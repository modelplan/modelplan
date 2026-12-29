// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../../generated/wire.js';
import type { CockpitRange } from '../range.js';
import { sessionTool } from '../session-binding.js';
import { modelKeys, publishedModelLookup } from './models.js';
import type { QuotaRow } from './quota.js';
import { subscriptionUsageTotals } from './usage.js';
import { addLocalCounts, localCountWindows, missingUsageWords, quotaUsageView } from './usage-data.js';

export function projectHomeUsage(data: WireCockpitData | undefined, rows: readonly QuotaRow[], range: CockpitRange,
  now: number, locale: 'en' | 'zh-CN', currentDay: boolean, countedAt: number) {
  const stamped = !currentDay && range !== 'today' && Number.isFinite(countedAt);
  const { todaySpend } = quotaUsageView(data, rows, currentDay, range, stamped);
  const values = new Map(subscriptionUsageTotals(data, rows, range, now, locale, currentDay, countedAt));
  if (currentDay || stamped) addLocalCounts(values, data, rows, range);
  const history = data?.history?.coverage === 'local-history' ? data.history : null;
  const bindings = history?.usage?.[range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d']?.bindings;
  const unassignedTools = new Set(bindings?.filter(binding => binding.subscriptionRef === null &&
    (binding.sessions || binding.tokens.total || binding.tokens.output)).map(binding => sessionTool(binding.source)));
  const measured = [...values.values()].filter(value => !value.localObserved);
  const completeShare = measured.length === rows.length && !rows.some(row => unassignedTools.has(row.row.id));
  const total = measured.reduce((sum, value) => sum + value.tokens, 0);
  function detail(row: QuotaRow) {
    const usage = values.get(row.id);
    if (!usage || usage.tokens === 0) return;
    const keys = data ? modelKeys(data, [row], range, now, false, currentDay) : [];
    let model = keys.at(0);
    if (usage.localObserved) {
      // Only name a leader that even the entire unnamed remainder could not beat or tie.
      const window = localCountWindows(data, [row], row, range)
        .find(({ source }) => source.subscriptionRef === row.id)?.window;
      const published = publishedModelLookup(data?.details);
      const named = window?.models.filter(entry => published.has(entry.model)) ?? [];
      const top = named.reduce((best, entry) => entry.tokens > (best?.tokens ?? 0) ? entry : best, named[0]);
      const unnamed = (window?.tokens ?? 0) - named.reduce((sum, entry) => sum + entry.tokens, 0);
      model = top && unnamed < top.tokens ? keys.find(key => key.model.id === top.model) : undefined;
    }
    const share = !usage.localObserved && measured.length > 1 && measured.every(value => value.unit === usage.unit) ?
      Math.round(100 * usage.tokens / total) : null;
    return { keys, model, share };
  }
  return { todaySpend, values, unassignedTools, completeShare, detail, missingFor: (row: QuotaRow) => missingUsageWords(data, row, locale) };
}
