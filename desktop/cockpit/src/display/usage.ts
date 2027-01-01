// SPDX-License-Identifier: MIT
import * as catalogue from '../../generated/catalogue.js';
import { observedModelName, shortModelName } from '../../shared/runtime/model-display.js';
import { usageExcludedKeySessions, usageExcludedSessions } from '../../generated/catalogue.js';
import type { WireCockpitData } from '../../generated/wire.js';
import type { CockpitRange } from '../range.js';
import { sessionTool } from '../session-binding.js';
import { glmKeyRowID } from '../provider-facts.js';
import { teCopy, teRangeNames } from '../strings/te/common.js';
import { teWhereWords, unconfirmedReason } from '../strings/te/where.js';
import { teUsageWords } from '../strings/te/usage.js';
import { teHomeQuotaWords } from '../strings/te/quota.js';
import { planLabel, retainedDate, memberName } from './messages.js';
import { estCostText } from '../prototype-cost.js';
import { observation } from './observation.js';
import { PAGE_SIZE, type QuotaRow } from './quota.js';
import { publishedModelLookup, type ModelKey } from './models.js';
import { currentReading, historyConsentPending, historyNotCounted, historyUnread, historyWaiting, localCountUnit, localCountWindows, missingUsageWords, noUsageSource,
  providerHistoryNotice, quotaUsageView, type QuotaUsage, subscriptionUsageModelRows, type UsageMember, usageNumber, usageSourceBindings,
  usageSourceName } from './usage-data.js';

type Locale = keyof typeof teUsageWords;
export type UsageCount = { tokens: number; priced: number; usd: number };
type UsageLine = {
  key: string;
  name: string;
  brand?: QuotaRow;
  detail?: string;
  member?: string;
  modelID?: string;
  current: boolean;
} & ({
  kind: 'reading';
  stale: boolean;
  shortName: string;
  price: string;
  shareLabel: string;
  published: boolean;
  unlisted: boolean;
  observedEffort?: string | null;
  effort?: { current: string | null; recommended: boolean };
  value?: UsageCount;
  unit: string;
  share: number | null;
  trend?: number[];
  missing?: { text: string; title?: string; sourceTitle?: string };
} | {
  kind: 'local';
  tokens: number;
  caption: string;
  partial: boolean;
});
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

const usagePrice = (value: UsageCount) => value.priced > 0 ? estCostText(value.usd) ?? '' : '';

/** Q16: the whole percent; above zero but under half a percent is "<1%". Shares are not forced to add up to 100. */
export const shareText = (share: number) => share > 0 && share < 0.5 ? '<1%' : Math.round(share) + '%';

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

export function dayKey(day: Date) {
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

export function subscriptionUsageTotals(data: WireCockpitData | undefined, rows: readonly UsageMember[], range: CockpitRange,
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

export type UsagePageModel = ReturnType<typeof projectUsage>;

export function projectUsage(data: WireCockpitData | undefined, rows: readonly QuotaRow[], visible: readonly QuotaRow[],
  selected: QuotaRow | undefined, keys: readonly ModelKey[], instant: number, deliveredAt: number, range: CockpitRange,
  locale: Locale, detected: Parameters<typeof historyWaiting>[3] = [],
  observe = (row: QuotaRow) => observation(locale, row, instant, true)) {
  const words = teUsageWords[locale], now = new Date(instant), delivery = new Date(deliveredAt);
  const pagedAll = !selected && rows.length > PAGE_SIZE;
  const scopeLabel = selected ? memberName(selected, locale) :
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
    bindings.members.has(binding.subscriptionRef) && (!selected || selected.id === binding.subscriptionRef));
  // The engine's share facts use the window for All and this account's bindings for one subscription.
  const engineShares = !!bindingRows && usage?.sessions?.some(session => session.tokenShares?.length);
  const withheld = !selected && !!bindingRows && bindingRows.length !== usage?.bindings?.length;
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
  // Legacy replies use the account readings. In a window with share facts, only a measured zero can
  // stand in for a missing binding: a positive reading could add tokens outside the engine's denominator.
  const readings = selected ? quotaUsageView(data, rows, currentDay, range, retained).values :
    subscriptionUsageTotals(data, rows, range, instant, locale, currentDay, deliveredAt);
  // A summary can replace a bucket count without carrying its price coverage.
  const bucketTotals = !bindingRows && cost ? new Map(totals) : undefined;
  const bound = new Map(bindingRows ? totals : []);
  if (!selected && !engineShares) totals.clear();
  for (const [id, value] of readings) {
    const own = bound.get(id), unfit = value.tokens ? value.unit !== usageUnit : unknownShare(id);
    if (own && (selected || engineShares || unfit || own.tokens === value.tokens)) totals.set(id, own);
    else if (!unfit && (!engineShares || !value.tokens))
      totals.set(id, { tokens: value.tokens, priced: cost && value.usd !== null ? value.tokens : 0, usd: value.usd ?? 0 });
  }
  const total = zero();
  for (const value of totals.values()) add(total, value);
  if (!selected) add(total, unbound);
  // Reviews and use without a session are already inside the window and its bindings. Never add them twice.
  // A window spanning hidden accounts cannot supply the visible subtotal, even when its own count is complete.
  const allTokens = !selected && !withheld && bindingRows ? usage?.tokens : undefined;
  // Incomplete bindings have no share denominator. Keep their output-only subtotal in the same unit as the rows.
  if (engineShares && !bindingOutput && allTokens?.complete) total.tokens = allTokens.total;
  const models = new Map<string, UsageCount>();
  if (selected && !usage?.bindings && (currentDay || retained)) for (const entry of subscriptionUsageModelRows(bindings, range, selected.id)) {
    const count = models.get(entry.model) ?? zero();
    add(count, { tokens: entry.pricedTokens + entry.unpricedTokens, priced: entry.pricedTokens, usd: entry.estimatedUsd ?? 0 });
    models.set(entry.model, count);
    if (entry.trend?.length === trendSize) entry.trend.forEach((tokens, index) => recordTrend(entry.model, index, tokens));
  }
  const names = publishedModelLookup(data?.details);
  const unlisted = new Map<string, { name: string; effort?: string | null }>();
  const ranking = selected && bindings.members.has(selected.id) ?
    usage?.subscriptionProjects?.find(scope => scope.subscriptionRef === selected.id) : undefined;
  if (selected && usage?.bindings) for (const entry of ranking?.models ?? []) {
    // A readable unpublished name keeps its own row. It has no list price or cost trend.
    const observed = names.has(entry.model) ? undefined : observedModelName(null, entry.modelDisplay);
    if (observed?.kind === 'unlisted') {
      const id = 'unlisted:' + observed.name;
      unlisted.set(id, { name: observed.name, effort: entry.effort ?? unlisted.get(id)?.effort });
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
  const efforts = new Map(keys.map(key => [key.model.id, { current: key.current, recommended: key.current === key.model.recommended }]));
  const amount = (value: UsageCount) => usageNumber(value.tokens).join('');
  const current = range === 'today' ? now.getHours() : trendSize - 1;
  // An account's chart stands beside its total, so it is drawn only when it adds up to it, as the large one below.
  const displayedCount = (row: QuotaRow, counted: UsageCount | undefined) =>
    waiting.tools.has(row.row.id) && !counted?.tokens ? undefined : counted;
  const offerHistory = historyConsentPending(detected, selected?.row.id);
  const single = [...models].filter(([, value]) => value.tokens > 0).sort((a, b) => b[1].tokens - a[1].tokens);
  const localEntries = currentDay || retained ? localCountWindows(data, rows, selected, range)
    .map(({ source, window }) => ({
      source: { subscriptionRef: source.subscriptionRef, source: source.source, availability: source.availability },
      window: { tokens: window.tokens, measure: window.measure, models: window.models.filter(entry => entry.model !== 'unknown') },
    })) : [];
  const countRefs = new Set(localEntries.flatMap(entry => entry.source.subscriptionRef ? [entry.source.subscriptionRef] : []));
  // While the page lists a local count, the shares have an incomplete base, so none is drawn.
  const listsLocal = localEntries.some(({ source }) => selected || !source.subscriptionRef || visible.some(row => row.id === source.subscriptionRef));
  // All spans every page. A local count takes the place of a missing row.
  const missingReadings = !selected ? rows.filter(row =>
    !row.consent && !countRefs.has(row.id) && !displayedCount(row, totals.get(row.id))) : [];
  // Unattributed use is in the total, but the accounts' shares are unknown.
  const incompleteTotal = withheld || allTokens?.complete === false || !!bindingOutput && !!usage?.tokens ||
    missingReadings.some(row => waiting.tools.has(row.row.id) || readings.get(row.id)?.tokens !== 0 || !unknownShare(row.id));
  const shareBase = !incompleteTotal && !missingReadings.length && !listsLocal && !bindingOutput && total.tokens > 0;
  const sourceNames = new Map<string, string>();
  // A count without a subscription names its tool. So do unassigned records when there is no subscription row.
  for (const id of [...localEntries.filter(entry => !entry.source.subscriptionRef).map(entry => entry.source.source),
      ...rows.length ? [] : unboundBySource.keys()]) sourceNames.set(id, usageSourceName(data, id, locale));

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
  const recorded = !selected && !hasTotals && bindingRows?.some(binding =>
    binding.subscriptionRef && (binding.tokens.total || binding.tokens.output || binding.sessions));
  const nothing = !selected && (recorded || historyUnread(data, rows)) ? words.noFigures : undefined;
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
  const excluded = bindingRows?.filter(binding => binding.subscriptionRef === null && concerns(binding.source)) ?? [];
  const excludedSessions = excluded.reduce((sum, binding) => sum + binding.sessions, 0);
  let reason = unboundBySource.size ? unconfirmedReason(locale, excluded) : '';
  if (selected?.account && excludedSessions) {
    reason = selected.row.id === glmKeyRowID && selected.account.route === 'api_key_api'
      ? usageExcludedKeySessions(locale, { count: excludedSessions }) : usageExcludedSessions(locale, { count: excludedSessions });
  }
  const chartTools = new Set(rows
    .filter(row => !row.consent && row.account).map(row => row.row.id));
  const peaks = (data?.details?.peaks ?? [])
    .filter(peak => chartTools.has(peak.rowId) && peak.status === 'confirmed')
    .map(peak => [Date.parse(peak.startsAt ?? ''), Date.parse(peak.endsAt ?? '')])
    .filter(([from, to]) => from < to);
  const overlapsPeak = (slot: Slot) => peaks.some(([from, to]) => from < slot.endsAt && to > slot.startsAt);
  const hasPeak = slots.some(overlapsPeak);
  const shownRange = range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d';
  const reported = bindings.history?.subscriptions.filter(subscription => rows.some(row => row.id === subscription.subscriptionRef));
  const measuredRange = !waiting.notice && (range !== 'today' || !total.tokens) && !!reported?.length &&
    reported.every(subscription => subscription.usage?.[shownRange]?.state === 'measured');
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
  const notice = providerHistoryNotice(data, selected, locale);
  const omittedModels = selected ? ranking?.otherModels ?? 0 :
    usage?.subscriptionProjects?.reduce((sum, scope) => sum + (rows.some(row => row.id === scope.subscriptionRef) ? scope.otherModels ?? 0 : 0), 0) ?? 0;
  const coverage = {
    accountingVersion: bindings.history?.usage?.accountingVersion,
    pricingPublicationId: bindings.history?.usage?.pricingPublicationId,
    basis: bindingRows ? 'session' : 'current-source',
    omittedModels, omittedScopes: usage?.otherSubscriptionProjects ?? 0, omittedUnboundModels: usage?.otherUnboundModels ?? 0,
    unpriced: usageUnit === 'total' && bindingRows ? Math.max(0, total.tokens - total.priced) : null,
    partial: incompleteTotal || !!localEntries.length || !!omittedModels || !!usage?.otherSubscriptionProjects || !!usage?.otherUnboundModels,
  } as const;
  const entries: UsageLine[] = [];
  const rowName = (row: QuotaRow) => memberName(row, locale);
  const plan = (row: QuotaRow) => observe(row) || planLabel(locale, row) || '';
  const linkedModel = (id: string) => names.has(id) && efforts.has(id) ? id : undefined;
  const reading = (row: QuotaRow, key: string, name: string, counted: UsageCount | undefined, share: number | null, model?: string) => {
    const value = displayedCount(row, counted);
    const blocked = row.consent || waiting.tools.has(row.row.id);
    const missing = value || blocked ? undefined : missingUsageWords(data, row, locale);
    const sourceTitle = !value && !blocked && !model && noUsageSource(data, row) ?
      teHomeQuotaWords[locale].noUsageSourceTitle.replace('{tool}', rowName(row)) : undefined;
    const trend = trends.get(model ?? key);
    // A subscription's trend must account for the whole reading.
    const complete = model || trend?.reduce((sum, tokens) => sum + tokens, 0) === (value?.tokens ?? 0);
    entries.push({
      kind: 'reading', key, name, shortName: shortModelName(name, modelNames),
      price: value ? usagePrice(value) : '',
      shareLabel: share === null ? '' : catalogue.whereShareRow(locale, { share: shareText(share) }),
      brand: selected ? undefined : row, detail: selected ? undefined : plan(row),
      member: !row.consent && !selected ? row.id : undefined,
      modelID: !row.consent && model ? linkedModel(model) : undefined,
      stale: row.stale, current: currentReading(row, retained), value, share,
      unit: bindingRows && model ? 'total' : usageUnit, trend: complete ? trend : undefined,
      published: !!model && names.has(model), unlisted: !!model && unlisted.has(model),
      observedEffort: model ? unlisted.get(model)?.effort : undefined,
      effort: model ? efforts.get(model) : undefined,
      missing: value ? undefined : { text: blocked ? words.waiting : missing?.short ?? words.noRecord, title: missing?.title, sourceTitle },
    });
  };
  const local = (entry: typeof localEntries[number], key: string, name: string, tokens: number,
      destination: Pick<UsageLine, 'member' | 'modelID' | 'brand' | 'detail'> = {}) => {
    const measure = entry.window.measure;
    entries.push({
      kind: 'local', key, name, tokens, ...destination, current: !retained,
      caption: measure === 'input-output' ? words.captionInputOutput : localCountUnit(measure, locale),
      partial: entry.source.availability === 'partial',
    });
  };
  if (selected) {
    for (const [id, value] of single) {
      const share = shareBase ? Math.min(100, 100 * value.tokens / total.tokens) : null;
      reading(selected, selected.id + ':' + id, names.get(id)?.name ?? unlisted.get(id)?.name ?? id, value, share, id);
    }
    for (const entry of localEntries) {
      const { source, window } = entry;
      if (source.subscriptionRef === null) {
        local(entry, source.source, rowName(selected), window.tokens ?? 0, { detail: words.toolWide });
      } else if (!window.models.length) {
        local(entry, selected.id, rowName(selected), window.tokens ?? 0);
      } else {
        for (const { model, tokens } of window.models)
          local(entry, selected.id + ':' + model, names.get(model)?.name ?? model, tokens, { modelID: linkedModel(model) });
      }
    }
  } else {
    for (const row of visible) {
      const value = totals.get(row.id);
      const share = shareBase && value ? 100 * value.tokens / total.tokens : null;
      if (value || !countRefs.has(row.id)) reading(row, row.id, rowName(row), value, share);
      for (const entry of localEntries.filter(entry => entry.source.subscriptionRef === row.id))
        local(entry, row.id, rowName(row), entry.window.tokens ?? 0, {
          brand: row, detail: plan(row), member: row.consent ? undefined : row.id,
        });
    }
    for (const entry of localEntries.filter(entry => !entry.source.subscriptionRef)) {
      const id = entry.source.source;
      local(entry, id, sourceNames.get(id) ?? id, entry.window.tokens ?? 0);
    }
  }
  const unsubscribed = !rows.length;
  const emptyPage = unsubscribed && !entries.length && !unboundBySource.size ?
    (range === 'today' ? words.noToday : words.noFigures) : undefined;
  const unboundRows = selected ? [] : [...unboundBySource].map(([source, value]) => ({
    source, value, price: usagePrice(value), name: unsubscribed ? sourceNames.get(source) ?? source : source, current: !retained,
  }));
  const showChart = hasTotals || split;
  const emptyChart = single.length ? words.noTimeBreakdown : uncounted.notice ? words.historyNotCounted :
    nothing ?? (range === 'today' && !currentDay ? words.noToday : words.empty);
  const unboundLabel = teWhereWords[locale].unboundHistory;
  const unboundText = (value: UsageCount) => unboundLabel + ' · ' + amount(value) + ' ' + greyUnit;
  const unboundAmount = unboundText(unbound);
  const chartSlots = slots.map((slot, index) => {
    const bar = bars[index];
    const measured = bar.tokens || (measuredRange && !slot.future);
    const figure = measured ? amount(bar) : '';
    return {
      ...slot, peak: overlapsPeak(slot), bar, unconfirmed: grey[index],
      showBar: !split || !!bar.tokens,
      amount: range !== 'today' && bar.tokens ? figure : '',
      description: slot.name + ' · ' + (measured ? figure + ' ' + unit :
        waiting.notice || uncounted.notice || nothing || words.empty),
      unconfirmedTitle: slot.name + ' · ' + unboundText(grey[index]),
    };
  });
  // The chart and its empty state use the same coverage decision as the heading.
  const lower = showChart ? (scoped ? 'chart' : 'no-breakdown') :
    notice === words.historyConsent ? 'settings' : localEntries.length ? 'local' :
    !notice && waiting.notice ? 'waiting' : 'message';
  // Only the same admitted source can establish that this is a gap in its history.
  // A stale delivery, an incomplete read or a missing time breakdown cannot.
  const earlier = !showChart && !notice && !nothing && !uncounted.notice && !single.length && (currentDay || retained) &&
    (cost?.daily ?? bindings.history?.daily ?? []).some(bucket => {
      const owner = bindings.owner(bucket.source);
      return owner && (!selected || owner === selected.id) && bucket.at < dayKey(new Date(slots[0].startsAt)) &&
        ('pricedTokens' in bucket ? bucket.pricedTokens + bucket.unpricedTokens : bucket.observedOutputTokens) > 0;
    });
  const permission = !showChart && (notice === words.historyConsent || !!waiting.notice);
  const countTools = new Set(localEntries.map(({ source }) =>
    rows.find(row => row.id === source.subscriptionRef)?.row.id ?? sessionTool(source.source) ?? source.source));
  const lowerReason = permission ? catalogue.usagePermission(locale) :
    lower === 'local' ? (countTools.size > 1 ? catalogue.usageNoDailyTools(locale) : catalogue.usageNoDailyTool(locale)) :
    earlier ? catalogue.usageNoRecords(locale) : '';
  // Until a longer translation is approved the short label stands alone.
  const title = permission ? catalogue.usagePermissionTitle(locale) : '';
  const permissionTitle = title === lowerReason ? '' : title;
  // A missing daily cost table says nothing about publication. Bindings still carry
  // the number of priced tokens, even when no estimate can be drawn.
  const pricedScope = bindingRows?.filter(binding => !selected || binding.subscriptionRef === selected.id);
  const noPrice = pricedScope ? pricedScope.some(binding => binding.tokens.total > 0) &&
    pricedScope.every(binding => binding.pricedTokens === 0) &&
    (selected || withheld || !usage?.costState || usage.costState === 'unpriced') : !total.priced &&
    [...totals].every(([id, count]) => {
      const bucket = bucketTotals?.get(id);
      return !count.tokens || (bucket?.tokens === count.tokens && bucket.priced === 0);
    });
  const priceNote = usageUnit === 'total' && total.tokens > 0 && noPrice ? catalogue.usageNoPrice(locale) : '';
  const price = usagePrice(total);
  const showDate = retained && !!(totals.size || hasTotals || split || single.length || localEntries.length);
  return {
    price, estimate: price ? price + ' ' + words.estimate : '',
    plan: planLabel(locale, selected), date: showDate ? retainedDate(locale, delivery) : undefined,
    unboundAmount, unboundNotice: unboundLabel + ' · ' + reason, unboundKey: unboundAmount + ' · ' + words.notInTotal,
    offerHistory, entries, settingsNotice: lower === 'settings' ? lowerReason : undefined,
    lowerReason, permission, permissionTitle, priceNote,
    range, locale, selected, unsubscribed, delivery, scopeLabel, retained, hasTotals, total, totals,
    usageUnit, unit, greyUnit, incompleteTotal, cost: !!cost, publicationStale: cost?.publicationStale,
    unboundRows, showUnbound: !!bindingRows && !!unboundBySource.size, reason, unbound,
    chartSlots, lower, emptyChart: lower === 'no-breakdown' ? words.noTimeBreakdown : notice ?? emptyChart,
    showPeak: hasPeak && hasTotals && scoped, showOwnKey: greyBars && bars.some(bar => bar.tokens),
    maximum, greyBars, greyDrawn, scoped, trendSize, current, split,
    showLocalExclusion: hasTotals && !!localEntries.length, showUnboundKey: split && !!unbound.tokens,
    emptyPage, emptyRows: totals.size && selected ? words.noModels : '',
    showDate,
    columnUnit: hasTotals && !(bindingRows && selected) ? unit : words.tokens,
    modelNames, someModelsMissing, coverage,
    elsewhere, waiting, uncounted, notice, start, recordedSince,
    allTotal, conclusion,
  } as const;
}
