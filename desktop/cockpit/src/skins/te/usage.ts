// SPDX-License-Identifier: MIT
import { observedModelName } from '../../../shared/runtime/model-display.js';
import { lastColumnHTML, leadName, leadRow, modelNameHTML, nameHTML, unlistedHTML, unlistedNameHTML } from './label.js';
import type { WireCockpitData } from '../../../generated/wire.js';
import { estCostText } from '../../prototype-cost.js';
import type { CockpitRange } from '../../range.js';
import { sessionTool } from '../../session-binding.js';
import { teCopy, teRangeNames } from '../../strings/te/common.js';
import { teHomeQuotaWords } from '../../strings/te/quota.js';
import { teWhereWords, unconfirmedReason } from '../../strings/te/where.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { effortMark } from './dot.js';
import { providerCatalogue } from '../../../generated/providers.js';
import { PAGE_SIZE, publishedModelLookup, type ModelKey, type QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { historyNotCounted, historyUnread, historySettingsOffer, historyWaiting, localCountUnit, localCountWindows, missingUsageWords, noUsageSource, providerHistoryNotice, quotaUsageView, type QuotaUsage, subscriptionUsageModelRows, usageNumber, usageSourceBindings } from './usage-data.js';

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

// The ledger can start before the first observation. Imported days can predate the ledger.
function shortRecordStart(history: WireCockpitData['history'], range: CockpitRange, end: Date) {
  if (!history || range === 'today') return null;
  const daily = new Date(countedDay(history.dailyFrom));
  const recorded = localDay(new Date(history.recordingSince ?? ''), 0);
  const validDaily = dayKey(daily) === history.dailyFrom;
  const start = validDaily && (!Number.isFinite(recorded.getTime()) || daily < recorded) ? daily : recorded;
  const boundary = localDay(end, range === '7d' ? -6 : -29);
  return start > boundary && start <= localDay(end, 0) ? start : null;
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
    instant: number, locale: Locale, currentDay: boolean, countedAt = NaN): ReadonlyMap<string, QuotaUsage> {
  const { values } = quotaUsageView(data, rows, currentDay, range, Number.isFinite(countedAt));
  const bindings = usageSourceBindings(data, rows);
  const { history, cost } = bindings;
  // Without a counted day the fallback buckets are not known to belong to the day shown.
  if (!currentDay && (range === 'today' || !Number.isFinite(countedAt))) return values;
  // Older packaged engines send source buckets without per-subscription totals. Keep the verified fallback for
  // those replies. A newer engine's explicit missing state is authoritative, even if it also sends buckets.
  const reported = new Set(history?.subscriptions.filter(binding => binding.usage).map(binding => binding.subscriptionRef));
  const window = history?.usage?.[range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d'];
  if (window?.bindings) {
    const members = new Set(rows.filter(row => !row.consent && row.account?.subscriptionRef === row.id &&
      data?.subscriptions.some(sub => sub.subscriptionRef === row.id)).map(row => row.id));
    const observed = new Map<string, UsageCount>();
    const hadInput = new Set<string>();
    const output = window.bindings.some(binding => !binding.tokens.complete &&
      (binding.subscriptionRef === null || members.has(binding.subscriptionRef)));
    for (const binding of window.bindings) {
      const ref = binding.subscriptionRef;
      if (!ref || !members.has(ref) || (reported.has(ref) && !values.has(ref))) continue;
      const count = observed.get(ref) ?? zero();
      add(count, { tokens: output ? binding.tokens.output : binding.tokens.total,
        priced: cost ? binding.pricedTokens : 0, usd: cost ? binding.costUsd ?? 0 : 0 });
      observed.set(ref, count);
      if (binding.tokens.total > 0) hadInput.add(ref);
    }
    // Bound observations are real usage even if the range summary carried a zero. Where the page counts output
    // tokens, a zero output also replaces a total-token summary, which must not be read as output.
    for (const [id, count] of observed) {
      const summary = values.get(id);
      if (!count.tokens && !(output && summary?.unit === 'total')) continue;
      values.set(id, { tokens: count.tokens, unit: output ? 'output' : 'total', usd: count.priced > 0 ? count.usd : null,
        ...(!count.tokens && (hadInput.has(id) || !!summary?.tokens) ? { used: true } : {}) });
    }
    return values;
  }
  if (!history?.subscriptions.some(binding => !reported.has(binding.subscriptionRef))) return values;
  const now = new Date(currentDay ? instant : countedAt);
  const { totals } = collectUsage(bindings, range, instant, now, usageSlots(now, range, locale, !currentDay), currentDay);
  for (const [id, count] of totals) {
    if (reported.has(id) || !count.tokens) continue;
    values.set(id, { tokens: count.tokens, unit: cost ? 'total' : 'output', usd: count.priced > 0 ? count.usd : null });
  }
  return values;
}

const usagePrice = (value: UsageCount) => value.priced > 0 ? estCostText(value.usd) ?? '' : '';

export function usageHTML(data: WireCockpitData | undefined, rows: QuotaRow[], visible: QuotaRow[], selected: QuotaRow | undefined, keys: ModelKey[], instant: number,
  deliveredAt: number, range: CockpitRange, locale: Locale, brand: (row: QuotaRow) => string, observe: (row: QuotaRow) => string,
  shareBar: (value: number) => string, detected: Parameters<typeof historyWaiting>[3] = []) {
  const words = teUsageWords[locale], now = new Date(instant), delivery = new Date(deliveredAt);
  const pagedAll = !selected && rows.length > PAGE_SIZE;
  const scopeLabel = selected ? selected.row.name[locale === 'en' ? 'en' : 'zh'] :
    pagedAll ? words.allCount.replace('{count}', String(rows.length)) : teCopy[locale].all;
  const bindings = usageSourceBindings(data, rows);
  const { cost } = bindings;
  // All only: a tool waiting for history permission has no count, so none of its figures, nor an empty total, reads as zero.
  const waiting = historyWaiting(selected ? undefined : data, rows, locale, selected ? [] : detected);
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
    (!selected || binding.subscriptionRef === selected.id));
  const usageUnit = bindingRows ? (bindingOutput ? 'output' : 'total') : (cost ? 'total' : 'output');
  // #2668: with an account selected, only history from its tool's sources concerns it.
  const concerns = (source: string) => !selected || sessionTool(source) === selected.row.id;
  const unbound = zero();
  const unboundOutput = bindingRows?.some(b => !b.subscriptionRef && concerns(b.source) && !b.tokens.complete);
  const unboundBySource = new Map<string, UsageCount>();
  if (bindingRows) {
    totals.clear();
    trends.clear();
    for (const binding of bindingRows) {
      const ref = binding.subscriptionRef;
      const output = selected && !ref ? unboundOutput : bindingOutput;
      const quantity = output || !binding.tokens.complete ? binding.tokens.output : binding.tokens.total;
      const value = { tokens: quantity, priced: cost ? binding.pricedTokens : 0, usd: cost ? binding.costUsd ?? 0 : 0 };
      if (ref) {
        const count = totals.get(ref) ?? zero();
        add(count, value);
        totals.set(ref, count);
      } else {
        if ((!quantity && !binding.sessions) || !concerns(binding.source)) continue;
        add(unbound, value);
        const source = unboundBySource.get(binding.source) ?? zero();
        add(source, value);
        unboundBySource.set(binding.source, source);
      }
    }
  }
  // The engine's measured total stands whether or not a time breakdown came with it, a measured zero included. Session
  // bindings are no time breakdown, so their figure stays. Another unit cannot be added to the page's; zero is zero in both.
  // The engine sums an account's linked sessions only: beside use of the account's own source that no account could be
  // given, its zero is not a measured zero but an unknown share, and the row says no record.
  const unlinked = new Set(bindingRows?.filter(binding => binding.subscriptionRef === null && (binding.tokens.total || binding.tokens.output))
    .map(binding => binding.source));
  const unknownShare = (id: string) => bindings.history?.subscriptions.find(subscription => subscription.subscriptionRef === id)
    ?.sources.some(({ source }) => unlinked.has(source));
  // All lists the readings Quota and Glance show, so a subscription without one has no figure here either.
  const readings = selected ? quotaUsageView(data, rows, currentDay, range, retained).values :
    subscriptionUsageTotals(data, rows, range, instant, locale, currentDay, deliveredAt);
  const bound = new Map(bindingRows ? totals : []);
  if (!selected) totals.clear();
  for (const [id, value] of readings) {
    const own = bound.get(id), unfit = value.tokens ? value.unit !== usageUnit : unknownShare(id);
    if (own && (selected || unfit || own.tokens === value.tokens)) totals.set(id, own);
    else if (!unfit) totals.set(id, { tokens: value.tokens, priced: cost && value.usd !== null ? value.tokens : 0, usd: value.usd ?? 0 });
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
  const names = publishedModelLookup(data?.details);
  const unlisted = new Map<string, string>();
  if (selected && usage?.bindings) for (const entry of usage.subscriptionProjects?.find(scope => scope.subscriptionRef === selected.id)?.models ?? []) {
    // A readable unpublished name keeps its own row. It has no list price or cost trend.
    const observed = names.has(entry.model) ? undefined : observedModelName(null, entry.modelDisplay);
    if (observed?.kind === 'unlisted') {
      const id = 'unlisted:' + observed.name;
      unlisted.set(id, observed.name);
      models.set(id, { ...zero(), tokens: entry.tokens + (models.get(id)?.tokens ?? 0) });
      continue;
    }
    // Unreadable names have no row: the accepted #2113 assumption in rocket-display-rules.md.
    if (entry.model === 'unknown') continue;
    const owned = cost?.models[modelWindow].filter(model => model.model === entry.model &&
      usage.bindings!.some(binding => binding.source === model.source && binding.subscriptionRef === selected.id) &&
      usage.bindings!.every(binding => binding.source !== model.source || binding.subscriptionRef === selected.id)) ?? [];
    const matching = owned.reduce((sum, model) => sum + model.pricedTokens + model.unpricedTokens, 0) === entry.tokens;
    models.set(entry.model, { tokens: entry.tokens, priced: matching ? owned.reduce((sum, model) => sum + model.pricedTokens, 0) : 0,
      usd: matching ? owned.reduce((sum, model) => sum + (model.estimatedUsd ?? 0), 0) : 0 });
    if (matching) for (const model of owned) if (model.trend?.length === trendSize) model.trend.forEach((tokens, index) => recordTrend(entry.model, index, tokens));
  }
  const modelNames = [...models.keys()].flatMap(id => names.get(id)?.name ?? []);
  const efforts = new Map(keys.map(key => [key.model.id, key]));
  const amount = (value: UsageCount) => usageNumber(value.tokens).join('');
  const current = range === 'today' ? now.getHours() : trendSize - 1;
  const trendHTML = (key: string, of?: number) => {
    const trend = trends.get(key);
    if (!trend || of !== undefined && trend.reduce((sum, tokens) => sum + tokens, 0) !== of) return '';
    const max = Math.max(1, ...trend);
    return `<svg data-role="te-usage-trend" viewBox="0 0 ${trendSize * 5} 20" preserveAspectRatio="none" aria-hidden="true">${trend.map((tokens, index) => {
      const height = Math.max(1, Math.round(tokens / max * 20));
      return `<rect x="${index * 5}" y="${20 - height}" width="3.4" height="${height}" data-tokens="${tokens}"
        data-current="${!retained && index === current}" data-last="${index === trendSize - 1}" data-future="${range === 'today' && !retained && index > current}"/>`;
    }).join('')}</svg>`;
  };
  // An account's chart stands beside its total, so it is drawn only when it adds up to it, as the large one below.
  const displayedCount = (row: QuotaRow, counted: UsageCount | undefined) =>
    waiting.tools.has(row.row.id) && !counted?.tokens ? undefined : counted;
  const line = (key: string, name: string, row: QuotaRow, counted: UsageCount | undefined, share: number | null, modelID?: string) => {
    const unallowed = waiting.tools.has(row.row.id);
    const value = displayedCount(row, counted);
    const missing = value ? undefined : missingUsageWords(data, row, locale);
    const price = value && usagePrice(value);
    const [digits, suffix] = value ? usageNumber(value.tokens) : ['', ''];
    const reading = value ? `<span class="te-value" data-reading="${html('usage:' + range + ':' + key)}"
      ${!row.stale && !row.failed && !retained ? `data-reading-value="${value.tokens}" data-reading-unit="${bindingRows && modelID ? 'total' : usageUnit}:${suffix}"` : ''}>
      <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
      ${share === null ? '' : `${shareBar(share)}<small class="te-usage-caption">${words.share}${shareText(share)}</small>`}</span>` :
      `<span class="te-muted"${missing && !row.consent && !unallowed ? ` title="${html(missing.title)}"` : ''}>${row.consent || unallowed ? words.waiting : missing?.short ?? words.noRecord}</span>${
        !row.consent && !unallowed && !modelID && noUsageSource(data, row) ? `<small class="te-usage-caption" title="${html(teHomeQuotaWords[locale].noUsageSourceTitle.replace('{tool}', row.row.name[locale === 'en' ? 'en' : 'zh']))}">${teHomeQuotaWords[locale].noUsageSource}</small>` : ''}`;
    const effort = modelID && efforts.get(modelID);
    const marker = modelID && unlisted.has(modelID) ? teWhereWords[locale].unlistedModel : '';
    const title = marker ? unlistedNameHTML(name, marker, 'b') :
      modelID && names.has(modelID) ? modelNameHTML(name, modelNames, 'b') : nameHTML(name, 'b');
    const detail = marker ? unlistedHTML(marker, effort && effort.current ? effortMark(effort.current) : '') : selected ? effort && effort.current ?
      `<small data-role="te-usage-effort">${effort.current === effort.model.recommended ? '<i class="star">★</i>' : ''}${html(effortMark(effort.current))}</small>` : '' :
      nameHTML(observe(row) || (locale === 'en' ? row.account?.plan.name?.en : row.account?.plan.name?.zh) || '', 'small');
    const link = row.consent ? '' : leadRow(key, selected ? undefined : row.id, modelID && names.has(modelID) && efforts.has(modelID) ? modelID : undefined);
    return `<div class="te-usage-row${row.stale ? ' stale' : ''}" role="row"${link}>
      <div class="te-usage-name" role="rowheader">${selected ? '' : brand(row)}${leadName(title, !!link)}${detail}</div>
      <div role="cell">${modelID ? trendHTML(modelID) : trendHTML(key, value?.tokens ?? 0)}</div>
      <div role="cell">${reading}</div><div class="te-usage-price" role="cell">${price ? `<b>${html(price)}</b>` : ''}</div></div>`;
  };
  const single = [...models].filter(([, value]) => value.tokens > 0).sort((a, b) => b[1].tokens - a[1].tokens);
  const localEntries = currentDay || retained ? localCountWindows(data, rows, selected, range) : [];
  const countRefs = new Set(localEntries.flatMap(entry => entry.source.subscriptionRef ? [entry.source.subscriptionRef] : []));
  // While the page lists a local count, the shares have an incomplete base, so none is drawn.
  const listsLocal = localEntries.some(({ source }) => selected || !source.subscriptionRef || visible.some(row => row.id === source.subscriptionRef));
  // All spans every page. A local count takes the place of a missing row.
  const missingReadings = !selected ? rows.filter(row =>
    !row.consent && !countRefs.has(row.id) && !displayedCount(row, totals.get(row.id))) : [];
  // Unattributed use is in the total, but the accounts' shares are unknown.
  const incompleteTotal = missingReadings.some(row => waiting.tools.has(row.row.id) ||
    readings.get(row.id)?.tokens !== 0 || !unknownShare(row.id));
  const rowName = (row: QuotaRow) => locale === 'en' ? row.row.name.en : row.row.name.zh;
  const planName = (row: QuotaRow) => observe(row) || (locale === 'en' ? row.account?.plan.name?.en : row.account?.plan.name?.zh) || '';
  // Keep unlike count measures and ledger cost totals separate.
  const localRow = (key: string, head: string, window: typeof localEntries[number]['window'], partial: boolean, tokens: number, link = '') => {
    const [digits, suffix] = usageNumber(tokens);
    return `<div class="te-usage-row" role="row"${link}><div class="te-usage-name" role="rowheader">${head}</div>
        <div role="cell"></div><div role="cell"><span class="te-value" data-reading="${html('usage:' + range + ':' + key)}" ${retained ? '' : `data-reading-value="${tokens}"`}>
        <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
        <small class="te-usage-caption te-local-caption">${html(window.measure === 'input-output' ? words.captionInputOutput : localCountUnit(window.measure, locale))} · ${html(partial ? words.incomplete : words.localObserved)}</small></span></div><div role="cell"></div></div>`;
  };
  const entries: string[] = [];
  if (selected) {
    for (const [id, value] of single)
      entries.push(line(selected.id + ':' + id, names.get(id)?.name ?? unlisted.get(id) ?? id, selected, value,
        !listsLocal && !bindingOutput && total.tokens > 0 ? Math.min(100, 100 * value.tokens / total.tokens) : null, id));
    for (const { source, window } of localEntries) {
      if (source.subscriptionRef === null) {
        entries.push(localRow(source.source, nameHTML(rowName(selected), 'b') + nameHTML(words.toolWide, 'small'),
          window, source.availability === 'partial', window.tokens ?? 0));
        continue;
      }
      // Unreadable names have no row (#2113); without a readable one the tool's own row keeps the count.
      const named = window.models.filter(entry => entry.model !== 'unknown');
      for (const entry of named.length ? named : [{ model: '', tokens: window.tokens ?? 0 }]) {
        const link = names.has(entry.model) && efforts.has(entry.model) ? leadRow('local:' + entry.model, undefined, entry.model) : '';
        entries.push(localRow(selected.id + (entry.model ? ':' + entry.model : ''),
          leadName(nameHTML(entry.model ? names.get(entry.model)?.name ?? entry.model : rowName(selected), 'b'), !!link),
          window, source.availability === 'partial', entry.tokens, link));
      }
    }
  } else {
    // A subscription's local count stands in its own place, under the same name cell as any other subscription row.
    for (const row of visible) {
      if (totals.has(row.id) || !countRefs.has(row.id)) entries.push(line(row.id, rowName(row), row, totals.get(row.id),
        !missingReadings.length && !listsLocal && total.tokens > 0 && totals.has(row.id) ? 100 * totals.get(row.id)!.tokens / total.tokens : null));
      for (const { source, window } of localEntries.filter(entry => entry.source.subscriptionRef === row.id))
        entries.push(localRow(row.id, `${brand(row)}${leadName(nameHTML(rowName(row), 'b'), !row.consent)}${nameHTML(planName(row), 'small')}`,
          window, source.availability === 'partial', window.tokens ?? 0, row.consent ? '' : leadRow('local:' + row.id, row.id)));
    }
    // A count without a subscription is one row of its tool, holding the window's total.
    for (const { source, window } of localEntries.filter(entry => !entry.source.subscriptionRef)) {
      const tool = data?.projection?.rows.find(row => row.id === source.source)?.name ??
        providerCatalogue.providers.find(provider => provider.id === source.source || (provider.countSources as readonly string[]).includes(source.source));
      entries.push(localRow(source.source, nameHTML(tool ? locale === 'en' ? tool.en : tool.zh : source.source, 'b'),
        window, source.availability === 'partial', window.tokens ?? 0));
    }
  }

  const hasTotals = (totals.size > 0 || (!selected && unboundBySource.size > 0)) && !(waiting.notice && !total.tokens);
  // A waiting tool on another page has no row here to say so. The line under the chart names it, where it is in view without scrolling.
  const elsewhere = hasTotals && [...waiting.tools].some(tool => !visible.some(row => row.row.id === tool));
  // #2991: records that the total leaves out are named under it, and without a total they are no "No recorded usage".
  const uncounted = historyNotCounted(selected ? undefined : data, rows.filter(row => !totals.has(row.id)), locale);
  // The record's start qualifies the ledger's totals only: a local count has its own reach, which may be longer.
  const start = hasTotals ? shortRecordStart(bindings.history, range, rangeDay) : null;
  const recordedSince = start && selected ? words.recordedSince.replace('{date}', start.toLocaleDateString(locale, {
    month: 'short', day: 'numeric',
  })) : '';
  const price = usagePrice(total);
  // The engine decides whether the publication behind these prices is stale (cost.publicationStale).
  const staleLabel = price && cost?.publicationStale ? `<span data-role="te-usage-price-stale">${html(words.priceStale)}</span>` : '';
  // Local counts are in no total: the line says so, and then claims no "All {n}".
  const uncountedLocal = hasTotals && localEntries.length ? `<span data-role="te-usage-local-excluded">${html(words.localExcluded)}</span>` : '';
  const nothing = !selected && historyUnread(data, rows) ? words.noFigures : undefined;
  // Time buckets describe whole sources. Require the chart to cover the displayed
  // bindings in the same unit, and require exclusive attribution for an account.
  const chartBindings = usage?.bindings;
  const chartCoverage = !selected || !chartBindings ? bindingRows &&
    bindingRows.every(binding => !(binding.tokens.total || binding.tokens.output) || chartSources.has(binding.source)) &&
    [...chartSources].every(source => bindingRows.some(binding => binding.source === source)) :
    [...chartSources].every(source => chartBindings.some(binding => binding.source === source && binding.subscriptionRef === selected.id && binding.state === 'bound') &&
      chartBindings.every(binding => binding.source !== source || (binding.subscriptionRef === selected.id && binding.state === 'bound'))) &&
    chartBindings.every(binding => binding.subscriptionRef !== selected.id || chartSources.has(binding.source));
  const drawn = bars.reduce((sum, bar) => sum + bar.tokens, 0);
  // Bars stand under the total only when they add up to it, a zero included: part of a breakdown would read as the whole,
  // and its empty columns as no use.
  const chartScoped = drawn === total.tokens && (!total.tokens || !chartBindings || (chartSources.size > 0 && chartCoverage &&
    usageUnit === (cost ? 'total' : 'output')));
  // Source-wide buckets can include other subscriptions. Only the engine's binding
  // slots can split a source across the selected account and unconfirmed records.
  const grey = slots.map(() => zero());
  const split = !!selected && !!unboundBySource.size;
  // Two series share the chart's scale only in one unit. Where the account's use is counted in the other, its bars stand
  // alone, and the unconfirmed amount is written out with its unit.
  const mixedUnits = split && total.tokens > 0 && !!unboundOutput !== !!bindingOutput;
  const greyDrawn = split && !mixedUnits;
  let scoped = chartScoped;
  if (split && bindingRows) {
    const own = bindingRows.filter(b => b.subscriptionRef === selected.id);
    const other = bindingRows.filter(b => b.subscriptionRef === null && concerns(b.source));
    const fill = (records: typeof bindingRows, target: UsageCount[], output: boolean) => {
      if (!records.every(b => b.slots?.length === slots.length &&
          b.tokens.complete === !output && b.slots.reduce((sum, n) => sum + n, 0) === (output ? b.tokens.output : b.tokens.total))) return false;
      records.forEach(b => b.slots!.forEach((n, i) => target[i].tokens += n));
      return true;
    };
    bars.forEach(bar => bar.tokens = 0);
    const unconfirmedComplete = !greyDrawn || fill(other, grey, !!unboundOutput);
    scoped = fill(own, bars, !!bindingOutput) && unconfirmedComplete &&
      bars.reduce((sum, bar) => sum + bar.tokens, 0) === total.tokens;
  }
  const maximum = Math.max(1, ...bars.map(bar => bar.tokens), ...grey.map(bar => bar.tokens));
  const greyBars = scoped && grey.some(bar => bar.tokens);
  const totalWords = mixedUnits ? words.reportedTotal : words.tokens;
  const unit = usageUnit === 'total' ? totalWords : words.output;
  const greyUnit = unboundOutput ? words.output : totalWords;
  if (bindingRows && unboundBySource.size) {
    const copy = teWhereWords[locale];
    const records = bindingRows.filter(binding => binding.subscriptionRef === null && concerns(binding.source));
    const reason = unconfirmedReason(locale, records);
    const notice = `${copy.unboundHistory} · ${reason}`;
    const heading = selected ? `<b${greyBars ? ' class="te-usage-grey-key"' : ''}>${copy.unboundHistory} · ${amount(unbound)} ${greyUnit}</b><br>${html(reason)}` : html(notice);
    entries.push(`<p class="te-muted" data-role="te-usage-unbound">${heading}</p>`);
    if (!selected) for (const [source, value] of unboundBySource) {
      entries.push(`<div role="row" class="te-usage-row"><div class="te-usage-name" role="rowheader">${nameHTML(source, 'b')}</div><div></div>
        <div role="cell"><span class="te-value" data-reading="usage:${range}:unbound:${html(source)}"
          ${retained ? '' : `data-reading-value="${value.tokens}" data-reading-unit="${usageUnit}"`}>
          <span class="te-reading-clip"><b><span data-role="reading-number">${usageNumber(value.tokens)[0]}<sup>${usageNumber(value.tokens)[1]}</sup></span></b></span>
        </span></div><div class="te-usage-price" role="cell"><b>${html(usagePrice(value))}</b></div></div>`);
    }
  }
  const chartTools = new Set(rows
    .filter(row => !row.consent && row.account).map(row => row.row.id));
  const peaks = (data?.details?.peaks ?? [])
    .filter(peak => chartTools.has(peak.rowId) && peak.status === 'confirmed')
    .map(peak => [Date.parse(peak.startsAt ?? ''), Date.parse(peak.endsAt ?? '')])
    .filter(([from, to]) => from < to);
  const overlapsPeak = (slot: Slot) => peaks.some(([from, to]) => from < slot.endsAt && to > slot.startsAt);
  const hasPeak = slots.some(overlapsPeak);
  const peakLabel = hasPeak && hasTotals && scoped ? `<span class="te-usage-peak">${words.peak}</span>` : '';
  // A short record leaves too little room in the heading for the local-count note and the price warning, and on a
  // kept All total for the peak legend too.
  const notesBelow = !!start;
  const peakBelow = notesBelow && !selected && retained;
  const notes = notesBelow ? [uncountedLocal, staleLabel, peakBelow ? peakLabel : ''].filter(Boolean) : [];
  const absent = hasTotals ? [elsewhere ? waiting.markup : '', uncounted.markup].filter(Boolean) : [];
  // One line cannot hold both: what the total is missing comes first, on a line of its own.
  // The chart names its second series and says that the total leaves it out, in view without scrolling the list above.
  const key = split && unbound.tokens ? `<span data-role="te-usage-key"${greyBars ? ' class="te-usage-grey-key"' : ''}>${
    html([teWhereWords[locale].unboundHistory, amount(unbound) + ' ' + greyUnit, words.notInTotal].join(' · '))}</span>` : '';
  const footLines = [[key], ...notes.length && absent.length ? [absent, notes] : [[recordedSince, ...notes, ...absent]]]
    .map(line => line.filter(Boolean)).filter(line => line.length);
  const foot = footLines.map(line => line.join(' · ')).join('<br>');
  const shownRange = range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d';
  const reported = bindings.history?.subscriptions.filter(subscription => rows.some(row => row.id === subscription.subscriptionRef));
  const measuredRange = !waiting.notice && (range !== 'today' || !total.tokens) && !!reported?.length &&
    reported.every(subscription => subscription.usage?.[shownRange]?.state === 'measured');
  // The chart stands on y 328 with its labels on y 344. Seven days and five weeks leave room for each column's amount above it.
  const labelled = range !== 'today';
  const chart = slots.map((slot, index) => {
    const bar = bars[index], unconfirmed = grey[index];
    const reach = (labelled ? 45 : 58) - (foot ? 14 * footLines.length : 0);
    const height = Math.round(bar.tokens * reach / maximum);
    const greyHeight = Math.round(unconfirmed.tokens * reach / maximum);
    const peak = overlapsPeak(slot);
    return `<div class="te-usage-slot" data-peak="${peak}"${greyDrawn ? ' data-split' : ''}>
      ${unconfirmed.tokens ? `<div data-role="te-usage-unconfirmed" data-height="${greyHeight}"
        title="${html(slot.name + ' · ' + teWhereWords[locale].unboundHistory + ' · ' + amount(unconfirmed) + ' ' + greyUnit)}"></div>` : ''}
      ${split && !bar.tokens ? '' : `<div data-role="te-usage-bar" data-current="${slot.current}" data-future="${slot.future}"
        data-height="${height}" title="${html(slot.name + ' · ' + (bar.tokens || (measuredRange && !slot.future) ? amount(bar) + ' ' + unit : waiting.notice || uncounted.notice || nothing || words.empty))}"></div>`}
      <span>${html(slot.label)}</span>${labelled && bar.tokens ? `<small class="te-usage-amount">${amount(bar)}</small>` : ''}</div>`;
  }).join('');
  const allTotal = pagedAll ? words.allTotal.replace('{count}', String(rows.length)) : '';
  // The first line of the lower area states the page's answer; what qualifies it stands grey at the right edge.
  const own = selected && !hasTotals && localEntries.length === 1 && localEntries[0]!.source.subscriptionRef ?
    localEntries[0]!.window : undefined;
  const rangeLabel = start && !selected ? words.since.replace('{date}', dayKey(start).slice(5)) : teRangeNames[locale][range];
  // Over unconfirmed records alone the title says that nothing is confirmed, rather than leave their bars unexplained.
  const noneConfirmed = split && !!unbound.tokens && !total.tokens && !own;
  const conclusion = rangeLabel + (noneConfirmed ? ' · ' + words.noConfirmedUse : hasTotals ? ' ' + amount(total) + ' ' + unit +
    (incompleteTotal ? ' · ' + words.incomplete : '') : own ?
    ' ' + usageNumber(own.tokens ?? 0).join('') + ' ' + (own.measure === 'output' ? words.output : words.tokens) : '');
  // Unreadable names and models past the wire's bound have no row.
  const someModelsMissing = !!own && own.models.some(entry => entry.model !== 'unknown') &&
    own.models.reduce((sum, entry) => sum + (entry.model === 'unknown' ? 0 : entry.tokens), 0) < (own.tokens ?? 0);
  const estimate = price ? price + ' ' + words.estimate : '';
  // D895 B2, as on Quota: the date leaves out the year and the hover text keeps it. It leads the grey part, so a long
  // line loses the peak legend or the price note, never the day of the figures.
  const asOf = (options: Intl.DateTimeFormatOptions) => html(words.asOf.replace('{date}', delivery.toLocaleDateString(locale, options)));
  const retainedLabel = retained && (totals.size || hasTotals || split || single.length || localEntries.length) ? `<span data-role="te-usage-retained" title="${
    asOf({ year: 'numeric', month: 'short', day: 'numeric' })}">${asOf({ month: 'short', day: 'numeric' })}</span>` : '';
  const qualifiers = [retainedLabel, notesBelow ? '' : uncountedLocal, uncountedLocal ? '' : allTotal,
    estimate, notesBelow ? '' : staleLabel, peakBelow ? '' : peakLabel];
  const notice = providerHistoryNotice(data, selected, locale);
  return {
    scopeLabel,
    labels: `<div class="te-usage-labels"><span></span><small>${range === 'today' ? words.hourly : words.daily}</small>
      <small>${hasTotals && !(bindingRows && selected) ? unit : words.tokens}</small>${lastColumnHTML(cost ? words.estimateLabel : '', selected, locale)}</div>`,
    top: `<div role="rowgroup" data-role="te-usage-rows" class="te-usage-rows">${entries.join('') ||
      (totals.size && selected ? `<p>${words.noModels}</p>` : '')}</div>`,
    lower: `<section class="te-usage-chart" data-role="te-usage-chart" data-range="${range}"${foot ? footLines.length > 1 ? ' data-foot="2"' : ' data-foot' : ''}>
      <h2${greyBars && bars.some(bar => bar.tokens) ? ' class="te-usage-own-key"' : ''}>${conclusion} <small>${qualifiers.filter(Boolean).join(' · ')}</small></h2>
      ${hasTotals || split ? (scoped ? `<div class="te-usage-bars">${chart}</div>` : `<p class="te-muted">${words.noTimeBreakdown}</p>`) : historySettingsOffer(notice, locale) || `<p class="te-muted">${localEntries.length ? [waiting.markup, words.localObserved, someModelsMissing ? words.someModelsMissing : ''].filter(Boolean).join(' · ') : !notice && waiting.markup || html(notice ??
        // Models listed above are recorded use; only their time breakdown is missing.
        (single.length ? words.noTimeBreakdown : uncounted.notice ? words.historyNotCounted : nothing ?? (range === 'today' && !currentDay ? words.noToday : words.empty)))}</p>`}
      ${foot ? `<p class="te-muted te-usage-waiting" data-role="te-usage-waiting">${foot}</p>` : ''}</section>`,
  };
}
