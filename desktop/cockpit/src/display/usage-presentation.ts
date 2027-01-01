// SPDX-License-Identifier: MIT
import { teHomeQuotaWords } from '../strings/te/quota.js';
import { teUsageWords } from '../strings/te/usage.js';
import { teWhereWords } from '../strings/te/where.js';
import { effortMark } from './effort-mark.js';
import { usageNumber } from './usage-data.js';
import type { UsagePageModel } from './usage.js';

/** Plain text for the same readings, captions and qualifiers in each drawing of Usage. */
export function presentUsage(view: UsagePageModel, lowerCovered = false) {
  const { locale, range, selected, date, price, lower, lowerReason, permission } = view;
  const words = teUsageWords[locale], history = teWhereWords[locale];
  const entries = view.entries.map(entry => {
    if (entry.kind === 'local') return {
      ...entry, number: usageNumber(entry.tokens),
      caption: [entry.caption, entry.partial ? words.incomplete : words.localObserved].join(' · '),
    };
    const { value, effort, unlisted, observedEffort } = entry;
    const tier = unlisted ? observedEffort : selected ? effort?.current : null;
    return {
      ...entry, number: value && usageNumber(value.tokens), caption: entry.shareLabel,
      missingSource: entry.missing?.sourceTitle ? teHomeQuotaWords[locale].noUsageSource : '',
      marker: unlisted ? history.unlistedModel : '', tier: tier ? effortMark(tier) : '',
      recommended: !!effort?.recommended, detail: selected ? undefined : entry.detail ?? '',
    };
  });

  const estimate = view.priceNote || view.estimate;
  // Keep the date with the figures when the lower heading can disappear.
  const dateAbove = !!date && (view.unsubscribed || lowerCovered);
  const unboundHeading = view.showUnbound ? {
    title: selected ? view.unboundAmount : '',
    text: selected ? view.reason : view.unboundNotice,
  } : undefined;
  const unboundRows = view.unboundRows.map(row => ({ ...row, number: usageNumber(row.value.tokens) }));
  const chartSlots = view.chartSlots.map(slot => ({
    ...slot, title: slot.description,
    unconfirmedTitle: slot.unconfirmed.tokens ? slot.unconfirmedTitle : '',
  }));

  // A permission reason takes precedence over both local-count notices. Otherwise the model list
  // can still be incomplete even when the lack of daily figures is explained separately.
  const missing = lower === 'local' && !permission && view.someModelsMissing ? words.someModelsMissing : '';
  const message = lowerReason || (lower === 'local' ? words.localObserved : lower === 'waiting' ? '' : view.emptyChart);
  return {
    entries, chartSlots, date, dateAbove, estimate, unboundHeading, unboundRows,
    trendCurrent: view.retained ? -1 : view.current,
    trendFuture: !view.retained && range === 'today' ? view.current + 1 : view.trendSize,
    absent: view.hasTotals ? (view.elsewhere ? [view.waiting, view.uncounted] : [view.uncounted]) : [],
    interval: range === 'today' ? words.hourly : words.daily,
    priceLabel: view.cost && (!view.unsubscribed || price) ? words.estimateLabel : '',
    staleLabel: price && view.publicationStale ? words.priceStale : '',
    localExclusion: view.showLocalExclusion ? words.localExcluded : '',
    allTotal: view.showLocalExclusion ? '' : view.allTotal,
    peak: view.showPeak ? words.peak : '',
    unboundKey: view.showUnboundKey ? view.unboundKey : '',
    waitingMessage: !lowerReason && (lower === 'local' || lower === 'waiting'),
    message: [message, missing].filter(Boolean).join(' · '),
  };
}

export type UsagePresentation = ReturnType<typeof presentUsage>;
