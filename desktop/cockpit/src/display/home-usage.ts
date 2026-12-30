// SPDX-License-Identifier: MIT
import { providerCatalogue } from '../../generated/providers.js';
import type { WireCockpitData } from '../../generated/wire.js';
import { deliveredMembers } from '../members.js';
import type { CockpitRange } from '../range.js';
import { sessionTool } from '../session-binding.js';
import { modelKeys, publishedModelLookup } from './models.js';
import { quotaDisplay, type QuotaRow } from './quota.js';
import { subscriptionUsageTotals } from './usage.js';
import { addLocalCounts, localCountWindows, missingUsageWords, quotaUsageView, type UsageMember } from './usage-data.js';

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
  // #3775: the share is of every subscription delivered, listed here or not; the figures written still come from `rows`.
  const everyone = new Map<string, UsageMember & { row: Pick<QuotaRow['row'], 'id'> }>((data ? deliveredMembers(data) : [])
    .map(({ key, row, account }) => [key, { id: key, row, account, consent: quotaDisplay(row, account, now).state === 'consent' }]));
  for (const row of rows) everyone.set(row.id, row);
  const members = [...everyone.values()];
  const readings = subscriptionUsageTotals(data, members, range, now, locale, currentDay, countedAt);
  const measured = [...readings.values()];
  // A tool's count without a subscription is in no reading.
  const unowned = new Set(localCountWindows(data, [], undefined, range).filter(({ window }) => window.tokens)
    .map(({ source }) => source.source));
  const countedTools = new Set<string>(providerCatalogue.providers
    .filter(({ countSources }) => (countSources as readonly string[]).some(source => unowned.has(source))).map(({ id }) => id));
  const completeShare = members.every(({ id, row }) => readings.has(id) && !unassignedTools.has(row.id) && !countedTools.has(row.id));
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
    // Both sides of the share come from `readings`: a member not listed can change the unit all of them are counted in.
    const reading = readings.get(row.id);
    const share = !usage.localObserved && reading?.tokens && measured.length > 1 &&
      measured.every(value => value.unit === reading.unit) ? Math.round(100 * reading.tokens / total) : null;
    return { keys, model, share };
  }
  return { todaySpend, values, unassignedTools, completeShare, detail, missingFor: (row: QuotaRow) => missingUsageWords(data, row, locale) };
}
