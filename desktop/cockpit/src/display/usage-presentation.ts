// SPDX-License-Identifier: MIT
import { whereShareRow } from '../../generated/catalogue.js';
import { estCostText } from '../prototype-cost.js';
import { teHomeQuotaWords } from '../strings/te/quota.js';
import { teUsageWords } from '../strings/te/usage.js';
import { teWhereWords } from '../strings/te/where.js';
import { effortMark } from './effort-mark.js';
import { usageNumber } from './usage-data.js';
import { shareText, type UsageCount, type UsagePageModel } from './usage.js';

const priceOf = (value?: UsageCount) => value && value.priced > 0 ? estCostText(value.usd) ?? '' : '';
const amount = (value: UsageCount) => usageNumber(value.tokens).join('');

/** Plain text for the same readings, captions and qualifiers in each drawing of Usage. */
export function presentUsage(view: UsagePageModel, lowerCovered = false) {
  const { locale, range, selected, delivery, lower, lowerReason, permission } = view;
  const words = teUsageWords[locale], history = teWhereWords[locale];
  const entries = view.entries.map(entry => {
    if (entry.kind === 'local') return {
      ...entry, number: usageNumber(entry.tokens),
      caption: [entry.caption, entry.partial ? words.incomplete : words.localObserved].join(' · '),
    };
    const { value, share, effort, unlisted, observedEffort } = entry;
    const tier = unlisted ? observedEffort : selected ? effort?.current : null;
    return {
      ...entry, number: value && usageNumber(value.tokens), price: priceOf(value),
      caption: share === null ? '' : whereShareRow(locale, { share: shareText(share) }),
      missingSource: entry.missing?.sourceTitle ? teHomeQuotaWords[locale].noUsageSource : '',
      marker: unlisted ? history.unlistedModel : '', tier: tier ? effortMark(tier) : '',
      recommended: !!effort?.recommended, detail: selected ? undefined : entry.detail ?? '',
    };
  });

  const price = priceOf(view.total);
  const estimate = view.priceNote || (price ? price + ' ' + words.estimate : '');
  const asOf = (options: Intl.DateTimeFormatOptions) => words.asOf.replace('{date}', delivery.toLocaleDateString(locale, options));
  const date = view.showDate ? { short: asOf({ month: 'short', day: 'numeric' }),
    full: asOf({ year: 'numeric', month: 'short', day: 'numeric' }) } : undefined;
  // Keep the date with the figures when the lower heading can disappear.
  const dateAbove = !!date && (view.unsubscribed || lowerCovered);
  const unboundAmount = (value: UsageCount) => history.unboundHistory + ' · ' + amount(value) + ' ' + view.greyUnit;
  const unboundHeading = view.showUnbound ? {
    title: selected ? unboundAmount(view.unbound) : '',
    text: selected ? view.reason : history.unboundHistory + ' · ' + view.reason,
  } : undefined;
  const unboundRows = view.unboundRows.map(row => ({ ...row, number: usageNumber(row.value.tokens), price: priceOf(row.value) }));
  const chartSlots = view.chartSlots.map(slot => ({
    ...slot, title: slot.name + ' · ' + slot.description,
    unconfirmedTitle: slot.unconfirmed.tokens ? slot.name + ' · ' + unboundAmount(slot.unconfirmed) : '',
    amount: range !== 'today' && slot.bar.tokens ? amount(slot.bar) : '',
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
    unboundKey: view.showUnboundKey ? unboundAmount(view.unbound) + ' · ' + words.notInTotal : '',
    waitingMessage: !lowerReason && (lower === 'local' || lower === 'waiting'),
    message: [message, missing].filter(Boolean).join(' · '),
  };
}

export type UsagePresentation = ReturnType<typeof presentUsage>;
