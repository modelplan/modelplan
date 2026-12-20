// SPDX-License-Identifier: MIT
import { modelName } from '../../model-name.js';
import { nameHTML } from './label.js';
import type { WireCockpitData } from '../../../generated/wire.js';
import { estCostText } from '../../prototype-cost.js';
import type { CockpitRange } from '../../range.js';
import { teCopy, teRangeNames } from '../../strings/te/common.js';
import { teWhereWords } from '../../strings/te/where.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { effortMark } from './dot.js';
import { PAGE_SIZE, publishedModelLookup, type ModelKey, type QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { providerHistoryNotice, quotaUsageView, type QuotaUsage, subscriptionUsageModelRows, usageNumber, usageSourceBindings } from './usage-data.js';

type Locale = keyof typeof teUsageWords;
type UsageCount = { tokens: number; priced: number; usd: number };
type Slot = { label: string; name: string; current: boolean; future: boolean; startsAt: number; endsAt: number };
const zero = (): UsageCount => ({ tokens: 0, priced: 0, usd: 0 });
const add = (a: UsageCount, b: UsageCount) => {
  a.tokens += b.tokens;
  a.priced += b.priced;
  a.usd += b.usd;
};

function localDay(now: Date, offset: number) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
}

/** Q16: the whole percent; above zero but under half a percent is "<1%". Shares are not forced to add up to 100. */
export const shareText = (share: number) => share > 0 && share < 0.5 ? '&lt;1%' : Math.round(share) + '%';

export function sameLocalDay(first: Date, second: Date) {
  return localDay(first, 0).getTime() === localDay(second, 0).getTime();
}

/** The start of the local day the engine counted a reply's ranges on. A reply is kept and drawn again later, so its
 * arrival says nothing about that day. Taken again for every drawing: after a change of time zone the same day starts at
 * another instant. NaN without one (an older engine): the numbers are not known to be today's. */
export function countedDay(calculatedOn: string | null | undefined) {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(calculatedOn ?? '') ?? [];
  return day ? new Date(Number(year), Number(month) - 1, Number(day)).getTime() : NaN;
}

function dayKey(day: Date) {
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
}

export function usageSlots(now: Date, range: CockpitRange, locale: Locale, retained: boolean) {
  const words = teUsageWords[locale], hour = now.getHours();
  if (range === 'today') {
    return Array.from({ length: 24 }, (_, index): Slot => ({
      label: index % 6 === 0 ? String(index) : '', name: String(index).padStart(2, '0') + ':00',
      current: index === hour, future: index > hour,
      startsAt: new Date(now.getFullYear(), now.getMonth(), now.getDate(), index).getTime(),
      endsAt: new Date(now.getFullYear(), now.getMonth(), now.getDate(), index + 1).getTime(),
    }));
  }
  if (range === '7d') {
    return Array.from({ length: 7 }, (_, index): Slot => {
      const date = localDay(now, index - 6);
      return { label: index === 6 && !retained ? words.now : date.toLocaleDateString(locale, { weekday: 'short' }),
        name: date.toLocaleDateString(locale), startsAt: date.getTime(), endsAt: localDay(now, index - 5).getTime(),
        current: index === 6 && !retained, future: false };
    });
  }
  return Array.from({ length: 5 }, (_, index): Slot => {
    const week = 4 - index;
    const start = localDay(now, -Math.min(29, 7 * week + 6));
    const end = localDay(now, -7 * week);
    // Q11: five columns counted back from today, the last one the 7 days that include today, the first only 2 days (30 = 4 x 7 + 2).
    // Each says its own dates, so a short first column is not mistaken for little use.
    const monthDay = (date: Date) => (date.getMonth() + 1) + '/' + date.getDate();
    const label = start.getMonth() === end.getMonth() ? monthDay(start) + '–' + end.getDate() : monthDay(start) + '–' + monthDay(end);
    return { label,
      name: start.toLocaleDateString(locale) + ' – ' + end.toLocaleDateString(locale),
      startsAt: start.getTime(), endsAt: localDay(now, 1 - 7 * week).getTime(), current: index === 4 && !retained, future: false };
  });
}

export function nextUsageDeadline(instant: number, range: CockpitRange) {
  const now = new Date(instant);
  if (range !== 'today') return localDay(now, 1).getTime();
  return instant + (60 - now.getMinutes()) * 60_000 - now.getSeconds() * 1000 - now.getMilliseconds();
}

function collectUsage({ history, cost, owner }: ReturnType<typeof usageSourceBindings>, range: CockpitRange,
    instant: number, rangeDay: Date, slots: readonly Slot[], counted: boolean) {
  const bars = slots.map(() => zero());
  const chartSources = new Set<string>();
  const totals = new Map<string, UsageCount>();
  const trendSize = range === 'today' ? 24 : range === '7d' ? 7 : 30;
  const days = new Map(Array.from({ length: range === 'today' ? 1 : trendSize }, (_, age) => [dayKey(localDay(rangeDay, -age)), age]));
  const trends = new Map<string, number[]>();
  function recordTrend(key: string, index: number, tokens: number) {
    const trend = trends.get(key) ?? Array<number>(trendSize).fill(0);
    trend[index] += tokens;
    trends.set(key, trend);
  }
  // Today's buckets are dated in the zone the engine counted in and cannot be re-dated here: they are today's only on
  // the day the page is showing.
  const dated = range !== 'today' || counted;
  const daily = dated ? cost?.daily ?? history?.daily ?? [] : [];
  const hourly = dated ? cost?.hourly ?? history?.hourly ?? [] : [];
  function record(total: Map<string, UsageCount>, source: string, value: UsageCount) {
    const ref = owner(source);
    if (!ref) return;
    const sum = total.get(ref) ?? zero();
    add(sum, value);
    total.set(ref, sum);
  }
  const bucketCount = (bucket: typeof daily[number]) => 'pricedTokens' in bucket ? {
    tokens: bucket.pricedTokens + bucket.unpricedTokens, priced: bucket.pricedTokens, usd: bucket.estimatedUsd,
  } : { tokens: bucket.observedOutputTokens, priced: 0, usd: 0 };

  for (const bucket of daily) {
    const age = days.get(bucket.at), ref = owner(bucket.source);
    if (age === undefined || !ref) continue;
    const value = bucketCount(bucket);
    record(totals, bucket.source, value);
    if (range !== 'today') {
      recordTrend(ref, trendSize - 1 - age, value.tokens);
      chartSources.add(bucket.source);
      add(bars[range === '7d' ? 6 - age : 4 - Math.floor(age / 7)], value);
    }
  }
  if (range === 'today') {
    const hourlyTotals = new Map<string, UsageCount>();
    for (const bucket of hourly) {
      const at = Date.parse(bucket.at);
      const ref = owner(bucket.source);
      if (!(slots[0].startsAt <= at && at <= instant) || !ref) continue;
      // A 24-slot wall-clock chart folds a repeated local hour into one slot.
      const value = bucketCount(bucket);
      const hour = new Date(at).getHours();
      chartSources.add(bucket.source);
      add(bars[hour], value);
      recordTrend(ref, hour, value.tokens);
      record(hourlyTotals, bucket.source, value);
    }
    for (const [ref, value] of hourlyTotals) if (!totals.has(ref)) totals.set(ref, value);
  }

  return { bars, chartSources, totals, trends, trendSize, recordTrend };
}

export function subscriptionUsageTotals(data: WireCockpitData | undefined, rows: readonly QuotaRow[], range: CockpitRange,
    instant: number, locale: Locale, currentDay: boolean): ReadonlyMap<string, QuotaUsage> {
  const { values } = quotaUsageView(data, rows, currentDay, range);
  const bindings = usageSourceBindings(data, rows);
  const { history, cost } = bindings;
  // Without a counted day the fallback buckets are not known to belong to the day shown.
  if (!currentDay) return values;
  // Older packaged engines send source buckets without per-subscription totals. Keep the verified fallback for
  // those replies. A newer engine's explicit missing state is authoritative, even if it also sends buckets.
  const reported = new Set(history?.subscriptions.filter(binding => binding.usage).map(binding => binding.subscriptionRef));
  if (!history?.subscriptions.some(binding => !reported.has(binding.subscriptionRef))) return values;
  const now = new Date(instant);
  const { totals } = collectUsage(bindings, range, instant, now, usageSlots(now, range, locale, false), currentDay);
  for (const [id, count] of totals) {
    if (reported.has(id)) continue;
    values.set(id, { tokens: count.tokens, unit: cost ? 'total' : 'output', usd: count.priced > 0 ? count.usd : null });
  }
  return values;
}

const usagePrice = (value: UsageCount) => value.priced > 0 ? estCostText(value.usd) ?? '' : '';

export function usageHTML(data: WireCockpitData | undefined, rows: QuotaRow[], visible: QuotaRow[], selected: QuotaRow | undefined, keys: ModelKey[], instant: number,
  deliveredAt: number, range: CockpitRange, locale: Locale, brand: (row: QuotaRow) => string, observe: (row: QuotaRow) => string,
  shareBar: (value: number) => string) {
  const words = teUsageWords[locale], now = new Date(instant), delivery = new Date(deliveredAt);
  const pagedAll = !selected && rows.length > PAGE_SIZE;
  const scopeLabel = selected ? selected.row.name[locale === 'en' ? 'en' : 'zh'] :
    pagedAll ? words.allCount.replace('{count}', String(rows.length)) : teCopy[locale].all;
  const bindings = usageSourceBindings(data, rows);
  const { history, cost } = bindings;
  const currentDay = sameLocalDay(now, delivery);
  // Model totals have no per-day breakdown. Retain their original chart and share denominator until a fresh delivery.
  const retained = range !== 'today' && !currentDay && Number.isFinite(deliveredAt);
  const rangeDay = retained ? delivery : now;
  const slots = usageSlots(rangeDay, range, locale, retained);
  const { bars, chartSources, totals, trends, trendSize, recordTrend } = collectUsage(bindings, range, instant, rangeDay, slots, currentDay);

  const modelWindow = range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d';
  const usage = currentDay || retained ? bindings.history?.usage?.[modelWindow] : undefined;
  const bindingRows = usage?.bindings?.filter(binding => binding.subscriptionRef === null ||
    rows.some(row => row.id === binding.subscriptionRef));
  const bindingOutput = bindingRows?.some(binding => !binding.tokens.complete &&
    (binding.subscriptionRef !== null || !selected));
  const usageUnit = bindingRows ? (bindingOutput ? 'output' : 'total') : (cost ? 'total' : 'output');
  const unbound = zero();
  const unboundBySource = new Map<string, UsageCount>();
  if (bindingRows) {
    totals.clear();
    trends.clear();
    for (const binding of bindingRows) {
      const ref = binding.subscriptionRef;
      const quantity = bindingOutput || !binding.tokens.complete ? binding.tokens.output : binding.tokens.total;
      const value = { tokens: quantity, priced: cost ? binding.pricedTokens : 0, usd: cost ? binding.costUsd ?? 0 : 0 };
      if (ref) {
        const count = totals.get(ref) ?? zero();
        add(count, value);
        totals.set(ref, count);
      } else {
        if (!quantity && !binding.sessions) continue;
        add(unbound, value);
        const source = unboundBySource.get(binding.source) ?? zero();
        add(source, value);
        unboundBySource.set(binding.source, source);
      }
    }
  }
  const total = zero();
  for (const value of totals.values()) add(total, value);
  if (!selected) add(total, unbound);
  const models = new Map<string, UsageCount>();
  if (selected && !usage?.bindings && (currentDay || retained)) for (const entry of subscriptionUsageModelRows(bindings, range, selected.id)) {
    const count = models.get(entry.model) ?? zero();
    add(count, { tokens: entry.pricedTokens + entry.unpricedTokens, priced: entry.pricedTokens, usd: entry.estimatedUsd ?? 0 });
    models.set(entry.model, count);
    if (entry.trend?.length === trendSize) entry.trend.forEach((tokens, index) => recordTrend(entry.model, index, tokens));
  }
  if (selected && usage?.bindings) for (const entry of usage.subscriptionProjects?.find(scope => scope.subscriptionRef === selected.id)?.models ?? []) {
    if (entry.model === 'unknown') continue;
    const owned = cost?.models[modelWindow].filter(model => model.model === entry.model &&
      usage.bindings!.some(binding => binding.source === model.source && binding.subscriptionRef === selected.id) &&
      usage.bindings!.every(binding => binding.source !== model.source || binding.subscriptionRef === selected.id)) ?? [];
    const matching = owned.reduce((sum, model) => sum + model.pricedTokens + model.unpricedTokens, 0) === entry.tokens;
    models.set(entry.model, { tokens: entry.tokens, priced: matching ? owned.reduce((sum, model) => sum + model.pricedTokens, 0) : 0,
      usd: matching ? owned.reduce((sum, model) => sum + (model.estimatedUsd ?? 0), 0) : 0 });
    if (matching) for (const model of owned) if (model.trend?.length === trendSize) model.trend.forEach((tokens, index) => recordTrend(entry.model, index, tokens));
  }
  // Only use source-wide unnamed cost rows when the selected account exclusively owns
  // every source in its binding scope. Otherwise the scoped ranking is the only safe evidence.
  if (selected && usage?.bindings && !bindingOutput) {
    const selectedBindings = usage.bindings.filter(binding => binding.subscriptionRef === selected.id);
    const sources = new Set(selectedBindings.map(binding => binding.source));
    if (usage.bindings.every(binding => !sources.has(binding.source) ||
      (binding.subscriptionRef === selected.id && binding.state === 'bound'))) {
      const unnamed = cost?.models[modelWindow].filter(model => model.model === 'unknown' && sources.has(model.source)) ?? [];
      const count = zero();
      for (const model of unnamed) count.tokens += model.pricedTokens + model.unpricedTokens;
      if (count.tokens) models.set('unknown', count);
    }
  }
  const names = publishedModelLookup(data?.details);
  const labels = new Map<string, ReturnType<typeof modelName>>();
  const scoped = selected && !selected.consent && selected.account?.subscriptionRef === selected.id &&
    data?.subscriptions.some(subscription => subscription.subscriptionRef === selected.id) && (currentDay || retained) &&
    history?.usage?.measure === 'total-tokens' ?
    history.usage[modelWindow].subscriptionProjects?.find(scope => scope.subscriptionRef === selected.id)?.models : undefined;
  if (scoped) {
    const counts = new Map<string, UsageCount>();
    for (const entry of scoped) {
      const published = names.get(entry.model);
      const name = modelName(published?.name, entry.modelDisplay, locale);
      const id = published ? entry.model : name.unlisted ? 'unlisted:' + name.name : 'unknown';
      labels.set(id, name);
      const count = counts.get(id) ?? zero();
      count.tokens += entry.tokens;
      counts.set(id, count);
    }
    // Current engines omit unreadable models from the scoped ranking. The cost feed aggregates all
    // unpublished tokens under its unnamed id. Subtract the named scoped rows before showing the remainder.
    const unnamed = [...models].filter(([id]) => !names.has(id)).reduce((sum, [, count]) => sum + count.tokens, 0);
    const named = [...counts].filter(([id]) => id.startsWith('unlisted:')).reduce((sum, [, count]) => sum + count.tokens, 0);
    const unreadable = Math.max(counts.get('unknown')?.tokens ?? 0, unnamed - named);
    if (unreadable > 0) counts.set('unknown', { ...zero(), tokens: unreadable });
    for (const [id, count] of models) {
      if (names.has(id) && !counts.has(id)) counts.set(id, count);
    }
    for (const [id, count] of counts) {
      const costCount = models.get(id);
      if (names.has(id) && costCount?.tokens === count.tokens) {
        count.priced = costCount.priced;
        count.usd = costCount.usd;
      } else {
        trends.delete(id);
      }
    }
    models.clear();
    for (const [id, count] of counts) models.set(id, count);
  } else {
    // Older engines have no display names on their cost rows. Combine unreadable ids into one row.
    const unknown = zero();
    for (const [id, count] of models) {
      if (names.has(id)) continue;
      add(unknown, count);
      models.delete(id);
      trends.delete(id);
    }
    if (unknown.tokens) models.set('unknown', unknown);
  }
  const efforts = new Map(keys.map(key => [key.model.id, key]));
  const amount = (value: UsageCount) => usageNumber(value.tokens).join('');
  const rangeLabel = teRangeNames[locale][range];
  const rangeText = `<small data-role="te-usage-range">${rangeLabel}</small>`;
  const current = range === 'today' ? now.getHours() : trendSize - 1;
  const trendHTML = (key: string) => {
    const trend = trends.get(key);
    if (!trend) return '';
    const max = Math.max(1, ...trend);
    return `<svg data-role="te-usage-trend" viewBox="0 0 ${trendSize * 5} 20" preserveAspectRatio="none" aria-hidden="true">${trend.map((tokens, index) => {
      const height = Math.max(1, Math.round(tokens / max * 20));
      return `<rect x="${index * 5}" y="${20 - height}" width="3.4" height="${height}" data-tokens="${tokens}"
        data-current="${!retained && index === current}" data-last="${index === trendSize - 1}"/>`;
    }).join('')}</svg>`;
  };
  const line = (key: string, name: string, row: QuotaRow, value: UsageCount | undefined, share: number | null, modelID?: string) => {
    const price = value && usagePrice(value);
    const [digits, suffix] = value ? usageNumber(value.tokens) : ['', ''];
    const reading = value ? `<span class="te-value" data-reading="${html('usage:' + range + ':' + key)}"
      ${!row.stale && !row.failed && !retained ? `data-reading-value="${value.tokens}" data-reading-unit="${modelID && (bindingRows || scoped) ? 'total' : usageUnit}:${suffix}"` : ''}>
      <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
      ${share === null ? '' : shareBar(share)}</span>
      <span class="te-usage-caption">${rangeText}${share === null ? '' : `<small>${words.share}${shareText(share)}</small>`}</span>` :
      `<span class="te-muted">${row.consent ? words.waiting : words.noRecord}</span>`;
    const effort = modelID && efforts.get(modelID);
    const detail = selected ? effort && effort.current ?
      `<small data-role="te-usage-effort">${effort.current === effort.model.recommended ? '<i class="star">★</i>' : ''}${effortMark(effort.current)}</small>` : '' :
      nameHTML(observe(row) || (locale === 'en' ? row.account?.plan.name?.en : row.account?.plan.name?.zh) || '', 'small');
    return `<div class="te-usage-row${row.stale ? ' stale' : ''}" role="row">
      <div class="te-usage-name" role="rowheader">${brand(row)}${nameHTML(name, 'b', modelID === 'unknown' ? 'te-muted' : '')}${detail}</div>
      <div role="cell">${trendHTML(modelID ?? key)}</div>
      <div role="cell">${reading}</div><div class="te-usage-price" role="cell">${price ? `<b>${html(price)}</b>${rangeText}` : ''}</div></div>`;
  };
  const single = [...models].filter(([, value]) => value.tokens > 0).sort((a, b) => b[1].tokens - a[1].tokens);
  const entries = selected ? single.map(([id, value]) =>
    line(selected.id + ':' + id, (labels.get(id) ?? modelName(names.get(id)?.name, undefined, locale)).label, selected, value, !bindingOutput && total.tokens > 0 && (bindingRows || cost || !scoped) ? Math.min(100, 100 * value.tokens / total.tokens) : null, id)) :
    visible.map(row => line(row.id, locale === 'en' ? row.row.name.en : row.row.name.zh, row, totals.get(row.id), null));

  if (bindingRows && unboundBySource.size) {
    const copy = teWhereWords[locale];
    const reasons = [...new Set(bindingRows.filter(binding => binding.subscriptionRef === null).map(binding => copy.bindingReasons[binding.reason as keyof typeof copy.bindingReasons]).filter(Boolean))];
    const notice = [copy.unboundHistory, ...reasons].join(' · ');
    entries.push(`<p class="te-muted" data-role="te-usage-unbound">${html(notice)}</p>`);
    if (!selected) for (const [source, value] of unboundBySource) {
      entries.push(`<div role="row" class="te-usage-row"><b role="rowheader">${html(source)}</b><span></span>
        <span role="cell" data-reading="usage:${range}:unbound:${html(source)}"
          ${retained ? '' : `data-reading-value="${value.tokens}" data-reading-unit="${usageUnit}"`}>
          <span data-role="reading-number">${amount(value)}</span>
        </span><span role="cell">${html(usagePrice(value))}</span></div>`);
    }
  }
  // Time buckets describe whole sources. Require the chart to cover the displayed
  // bindings in the same unit, and require exclusive attribution for an account.
  const chartBindings = usage?.bindings;
  const chartCoverage = !selected || !chartBindings ? bindingRows &&
    bindingRows.every(binding => !(binding.tokens.total || binding.tokens.output) || chartSources.has(binding.source)) &&
    [...chartSources].every(source => bindingRows.some(binding => binding.source === source)) :
    [...chartSources].every(source => chartBindings.some(binding => binding.source === source && binding.subscriptionRef === selected.id && binding.state === 'bound') &&
      chartBindings.every(binding => binding.source !== source || (binding.subscriptionRef === selected.id && binding.state === 'bound'))) &&
    chartBindings.every(binding => binding.subscriptionRef !== selected.id || chartSources.has(binding.source));
  const chartScoped = !chartBindings || (chartSources.size > 0 && chartCoverage &&
    usageUnit === (cost ? 'total' : 'output') && bars.reduce((sum, bar) => sum + bar.tokens, 0) === total.tokens);
  const maximum = Math.max(1, ...bars.map(bar => bar.tokens));
  const chartTools = new Set(rows
    .filter(row => !row.consent && row.account).map(row => row.row.id));
  const peaks = (data?.details?.peaks ?? [])
    .filter(peak => chartTools.has(peak.rowId) && peak.status === 'confirmed')
    .map(peak => [Date.parse(peak.startsAt ?? ''), Date.parse(peak.endsAt ?? '')])
    .filter(([from, to]) => from < to);
  const overlapsPeak = (slot: Slot) => peaks.some(([from, to]) => from < slot.endsAt && to > slot.startsAt);
  const hasPeak = slots.some(overlapsPeak);
  const shownRange = range === '7d' ? 'recent7d' : 'recent30d';
  const reported = bindings.history?.subscriptions.filter(subscription => rows.some(row => row.id === subscription.subscriptionRef));
  const measuredRange = range !== 'today' && !!reported?.length &&
    reported.every(subscription => subscription.usage?.[shownRange]?.state === 'measured');
  const chart = slots.map((slot, index) => {
    const bar = bars[index], height = Math.round(bar.tokens * (hasPeak ? 52 : 66) / maximum);
    const peak = overlapsPeak(slot);
    return `<div class="te-usage-slot" data-peak="${peak}">
      <div data-role="te-usage-bar" data-current="${slot.current}" data-future="${slot.future}"
        data-height="${height}" title="${html(slot.name + ' · ' + (bar.tokens || measuredRange ? amount(bar) + ' ' + (cost ? words.tokens : words.output) : words.empty))}"></div>
      <span>${html(slot.label)}</span></div>`;
  }).join('');
  const price = usagePrice(total);
  const unit = usageUnit === 'total' ? words.tokens : words.output;
  const hasTotals = totals.size > 0 || (!selected && unboundBySource.size > 0);
  const allTotalPrefix = pagedAll ? words.allTotal.replace('{count}', String(rows.length)) + ' · ' : '';
  const totalLabel = hasTotals ? amount(total) + ' ' + unit + (price ? ' · ' + price + ' ' + words.estimate : '') :
    pagedAll ? words.tokens : unit;
  // The engine decides whether the publication behind these prices is stale (cost.publicationStale); this page only says so.
  const staleLabel = price && cost?.publicationStale ? ` · <span data-role="te-usage-price-stale">${html(words.priceStale)}</span>` : '';
  const retainedLabel = retained && totals.size ? ` · <span data-role="te-usage-retained">${html(words.asOf.replace('{date}',
    delivery.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })))}</span>` : '';
  return {
    scopeLabel,
    rangeLabel,
    labels: `<div class="te-usage-labels"><span></span><small>${range === 'today' ? words.hourly : words.daily}</small>
      <small>${hasTotals && !(selected && (bindingRows || scoped)) ? unit : words.tokens}</small><small>${cost ? words.estimateLabel : ''}</small></div>`,
    top: `<div role="rowgroup" data-role="te-usage-rows" class="te-usage-rows">${entries.join('') ||
      (totals.size && selected ? `<p>${words.noModels}</p>` : '')}</div>`,
    lower: `<section class="te-usage-chart" data-role="te-usage-chart" data-peak="${hasPeak}">
      <h2>${words[range]}<small>${allTotalPrefix + totalLabel}${staleLabel}${retainedLabel}</small></h2>
      ${hasTotals ? (chartScoped ? `<div class="te-usage-bars">${chart}</div>
      ${hasPeak ? `<small class="te-usage-peak">${words.peak}</small>` : ''}` : `<p class="te-muted">${selected ? words.noAccountBreakdown : words.noTimeBreakdown}</p>`) : `<p class="te-muted">${providerHistoryNotice(data, selected, locale) ?? (range === 'today' && !currentDay ? words.noToday : words.empty)}</p>`}</section>`,
  };
}
