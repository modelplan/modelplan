// SPDX-License-Identifier: MIT
import type { WireAccount, WireCockpitData, WireCockpitEffortLadder, WireCockpitPublicationModel, WireCockpitUsageScopedModel,
  WireQuotaDisplay, WireRow, WireWindow } from '../../../generated/wire.js';
import { cockpitMembers, hasHiddenMembers, memberOrder, unavailableZCodeMember } from '../../members.js';
import { forecastPace, runOutMinutes, scopedWindow, withoutExpiredCredits } from '../../prototype-data-adapter.js';
import type { CockpitRange } from '../../range.js';
import { memberModelList } from '../../plan-models.js';
import { providerCatalogue } from '../../../generated/providers.js';
import { displayEffort } from '../../display-effort.js';
import { modelName } from '../../model-name.js';
import { accountWorkingUntil } from '../../session-activity.js';
import { subscriptionUsageModelRows, usageSourceBindings } from './usage-data.js';

export const PAGE_SIZE = 4;
/** How long an activity record counts as running. The age of a quota reading is Go's (quotaDisplay), never compared here. */
export const STALE_MS = 10 * 60_000;

export interface QuotaWindow {
  wire: WireWindow;
  remaining: number | null;
  reset: number;
  runOut: number | null;
  /** The engine's run-out time also when the reset is unknown: the Full Panel writes no warning then, but the gap list still needs it. */
  forecastAt?: number | null;
  full: boolean;
  /** The engine's pace for this window (null when it has no current forecast). Only the engine decides it lasts to its reset. */
  pace: 'tight' | 'on_track' | 'surplus' | 'exhausted' | 'full' | null;
}

export interface QuotaRow {
  id: string;
  row: WireRow;
  account?: WireAccount;
  /** Q2: Go's verdict for this moment. The fields below only spell it out; this page decides none of them. */
  display: WireQuotaDisplay;
  consent: boolean;
  failed: boolean;
  stale: boolean;
  observed: number;
  /** The wallet's own display deadline (ms), kept after the wallet is dropped; NaN when none. */
  walletUntil: number;
  workingUntil: number | null;
  windows: QuotaWindow[];
}

const time = (value?: string | null) => value ? Date.parse(value) : NaN;

/** The entry of Go's timeline that holds at `now`. Without one (an engine before quotaDisplayV1) kept values stay, but no conclusion. */
export function quotaDisplay(row: WireRow, account: WireAccount | undefined, now: number): WireQuotaDisplay {
  const timeline = (account ? account.quotaDisplay : row.quotaDisplay) ?? [];
  return timeline.filter(entry => !entry.from || time(entry.from) <= now).at(-1) ?? {
    state: account && account.valueState !== 'none' ? 'stale' : 'none', available: false, payAsYouGo: false, readingUsable: false, order: '',
    cells: [{}, {}], windows: (account?.windows ?? []).filter(window => window.remainingPercent !== null).map(({ id }) => ({ id, state: 'stale' })),
  };
}

export function quotaRows(data: WireCockpitData, now: number, managedSubscriptions = false): QuotaRow[] {
  const rows = cockpitMembers(data).map(({ key, row, account }) => quotaRow(data, key, row, account, now));
  // The host's widget catalogue is the membership boundary. Pending tools belong in Subscriptions.
  if (managedSubscriptions) return rows.filter(({ row, account, consent, failed }) => {
    if (consent || row.state === 'unsupported') return false;
    const hasReading = account?.valueState === 'current' || account?.valueState === 'retained';
    if (row.state === 'off') return row.reason.code === 'ok' && hasReading;
    return !failed || hasReading || (account !== undefined && unavailableZCodeMember(row, account));
  });
  const consentRows = data.projection.rows.filter(row => quotaDisplay(row, undefined, now).state === 'consent' && !rows.some(member => member.row === row));
  const order = memberOrder();
  const positions = new Map(data.projection.rows.map((row, index) => [row.id, index]));
  const rank = (row: QuotaRow) => {
    const index = order.indexOf(row.id);
    return index < 0 ? order.length + (positions.get(row.row.id) ?? 0) : index;
  };
  return [...rows, ...consentRows.map(row => quotaRow(data, 'consent:' + row.id, row, undefined, now))]
    .sort((a, b) => rank(a) - rank(b));
}

function quotaRow(data: WireCockpitData, id: string, row: WireRow, account: WireAccount | undefined, now: number): QuotaRow {
  const observed = time(account?.observedAt);
  const display = quotaDisplay(row, account, now);
  const consent = display.state === 'consent', failed = display.state === 'failed';
  const stale = failed || display.state === 'stale';
  const windows = !account || consent ? [] : account.windows.map(wire => {
    const shown = display.windows.find(window => window.id === wire.id);
    const unknownReset = !wire.resetsAt;
    // Go claims no early run-out without a known reset, so no surface writes one then. Only the gap list still reads the
    // engine's own forecast for a window with no reset (rulings 12-16); it is read here, never judged.
    const minutes = !unknownReset || !shown || stale || shown.state === 'stale' ? null : runOutMinutes(data, row.id, account, wire, now, true);
    const forecastAt = minutes === null ? null : now + minutes * 60_000;
    const runOut = shown?.runsOutAt ? time(shown.runsOutAt) : null;
    return { wire, remaining: shown ? wire.remainingPercent : null, reset: time(wire.resetsAt), runOut, forecastAt: unknownReset ? forecastAt : runOut,
      full: !!shown && wire.full === true, pace: stale ? null : forecastPace(data, row.id, account, wire, now) };
  });
  const workingUntil = !account || consent || stale || display.state === 'none' ? null : accountWorkingUntil({
    ...account,
    activity: account.activity?.filter(activity => {
      const record = time(activity.recordAt);
      return record <= now && now < record + STALE_MS;
    }),
  }, now, row);
  const signalDeadline = Math.max(...(account?.activity ?? []).filter(activity => activity.bindingVerified &&
    activity.subscriptionRef === account?.subscriptionRef && time(activity.recordAt) <= now)
    .map(activity => time(activity.recordAt) + STALE_MS));
  return { id, row, workingUntil: workingUntil === null ? null : Math.min(workingUntil, signalDeadline), account: consent || !account ? undefined : withoutExpiredCredits(account, now), walletUntil: time(account?.credits?.displayUntil), display, consent, failed, stale, observed, windows };
}

export const planWide = (window: QuotaWindow): boolean => !scopedWindow(window.wire);

const windowOf = (row: QuotaRow, id?: string) => id === undefined ? undefined : row.windows.find(window => window.wire.id === id);

/** The plan-wide window the user is shown: the one that stops them first, held for ten minutes after a switch (P2-52). */
export const displayedWindow = (row: QuotaRow) => windowOf(row, row.display.limitingWindowId);

/** D794: the overview's short and long cell, and the tighter of the two. */
export const quotaCells = (row: QuotaRow) => ({
  fields: row.display.cells.map(cell => windowOf(row, cell.windowId)), tightest: windowOf(row, row.display.tightestWindowId),
});

/** An all-failed conclusion can refer to grey readings only if one is still displayed. */
export function hasRetainedQuota(rows: readonly QuotaRow[]): boolean {
  return rows.some(row => row.account?.valueState === 'retained' && row.windows.some(window => window.remaining !== null));
}

/** A reading that still carries conclusions: not waiting, failed or old, and not a kept one. */
export const readingCurrent = (row: QuotaRow): boolean =>
  !row.consent && !row.failed && !row.stale && row.account?.valueState === 'current';

/** Compatibility query for the saved-login field tests, using the engine's display verdict. */
export function glanceReadingCurrent(row: QuotaRow, _now: number): boolean {
  return readingCurrent(row);
}

export function quotaDeadline(rows: QuotaRow[], now: number): number | null {
  const next = Math.min(...rows.flatMap(row => [row.workingUntil ?? NaN, time(row.account?.nextChangeAt), row.walletUntil,
    ...(row.account ? row.account.quotaDisplay : row.row.quotaDisplay)?.map(entry => time(entry.from)) ?? [],
    ...row.windows.flatMap(window => [window.reset, window.runOut ?? NaN])])
    .filter(value => value > now));
  return Number.isFinite(next) ? next : null;
}

export interface ModelKey {
  model: Pick<WireCockpitPublicationModel, 'id' | 'name' | 'efforts' | 'recommended'>;
  /** The effort the model ran at last; null when nothing dates one. Only this is ever marked as current. */
  current: string | null;
  /** The comparison baseline, if available. A ladder can have detents without a baseline. */
  base: string | null;
  ladder?: WireCockpitEffortLadder;
  unused?: boolean;
  /** A verified roster excludes a previously used model from the chart. */
  chartExcluded?: boolean;
}

/** A fallback is a chart/compare reference only, never an observed or recommended tier. */
export function unusedEffort(key: ModelKey | undefined): string | null {
  if (!key || key.current || key.model.recommended || key.model.efforts.some(level => level.star)) return null;
  return displayEffort(key.model).effort?.effort ?? null;
}

export function indicatedEffort(key: ModelKey | undefined): string | null {
  return key?.current ?? key?.model.efforts.find(level => level.effort === key.model.recommended || level.star)?.effort ?? null;
}

export function publishedModelLookup(details: WireCockpitData['details']) {
  const publication = [...details?.publishedModels ?? [], ...details?.publication?.models ?? []];
  // A model with only ranking metadata has no published effort levels.
  return new Map(publication.map(model => [model.id, model.efforts == null ? { ...model, efforts: [] } : model]));
}

export function modelKeys(data: WireCockpitData, rows: QuotaRow[], range: CockpitRange, now: number, all: boolean, currentDay = true, locale = 'en', includeUnused = false): ModelKey[] {
  const byID = publishedModelLookup(data.details);
  const comparisons = data.details?.effortComparisons;
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const publicationMatches = comparisons?.publicationId === data.details?.publication?.publicationId;
  // All's Go ranking and current evidence include hidden members. Rank from visible observations instead
  // and use the public recommendation, which is independent of the hidden evidence.
  const visibleAll = all && hasHiddenMembers(data);
  const fallbackKey = (model: ModelKey['model'], fromUsage = false): ModelKey => {
    const recommended = model.efforts.find(level => level.effort === model.recommended)?.effort ?? null;
    const fallback = unusedEffort({ model, current: null, base: null });
    const publishedLadder = publicationMatches ? comparisons?.fallbackLadders?.find(candidate =>
      candidate.model === model.id && !candidate.current && ((candidate.baseline?.effort ?? null) === recommended ||
        (!!fallback && candidate.baseline?.effort === fallback))) : undefined;
    const ladder = publishedLadder ?? ((fromUsage || visibleAll || !recommended) && model.efforts.length ?
      { model: model.id, current: '', efforts: model.efforts.map(level => level.effort), targets: [] } : undefined);
    const base = (publishedLadder?.baseline || visibleAll) && recommended && ladder?.efforts.includes(recommended) ? recommended : null;
    return { model, current: null, base, ladder };
  };
  const complete = (used: ModelKey[]) => {
    if (!includeUnused) return used;
    const carriers = rows.flatMap(row => row.account?.subscriptionRef === row.id && verified.has(row.id) ? [{
      makerIDs: providerCatalogue.providers.find(provider => provider.id === row.row.id)?.defaultMakers ?? [],
      models: memberModelList(data, row.row.id, row.account.plan.id, row.account.subscriptionRef),
    }] : []);
    const carriesModel = (carrier: typeof carriers[number], model: WireCockpitPublicationModel) =>
      carrier.models ? carrier.models.has(model.id) : (carrier.makerIDs as readonly string[]).includes(model.developerId);
    const offered = (model: WireCockpitPublicationModel) => carriers.some(carrier => carriesModel(carrier, model));
    const usedIDs = new Set(used.map(key => key.model.id));
    const ability = (model: ModelKey['model']) => displayEffort(model).effort?.ability ?? -Infinity;
    const ordered = [...byID.values()].filter(offered).sort((a, b) => ability(b) - ability(a));
    const strongest = new Set(carriers.flatMap(carrier => {
      const model = ordered.find(entry => carriesModel(carrier, entry) && displayEffort(entry).isStar);
      return model ? [model.id] : [];
    }));
    const unused = ordered.filter(model => !usedIDs.has(model.id))
      .sort((a, b) => Number(strongest.has(b.id)) - Number(strongest.has(a.id)))
      .map(model => ({ ...fallbackKey(model), unused: true }));
    // A legacy feed with no explicit roster cannot establish that a recorded model has been retired.
    const rosterKnown = carriers.length > 0 && carriers.every(carrier => carrier.models !== null);
    return [...used.map(key => rosterKnown && byID.has(key.model.id) && !offered(byID.get(key.model.id)!) ?
      { ...key, chartExcluded: true } : key), ...unused];
  };
  // Each subscription's place on screen, for the tie order on both paths below: most used first; on equal use the key
  // showing ★ (current effort is the recommended one) first, then subscription order.
  const positions = new Map(rows.flatMap((row, index) =>
    row.account?.subscriptionRef && row.account.subscriptionRef === row.id && verified.has(row.id) ? [[row.id, index] as const] : []));
  // Like Usage, this ranks source-wide totals for the current verified binding. They supply no session or effort evidence.
  const withUsageModels = (liveKeys: ModelKey[]) => {
    if (all || !currentDay || !rows[0]) return liveKeys;
    const totals = new Map<string, number>();
    for (const entry of subscriptionUsageModelRows(usageSourceBindings(data, rows), range, rows[0].id)) {
      totals.set(entry.model, (totals.get(entry.model) ?? 0) + entry.pricedTokens + entry.unpricedTokens);
    }
    const liveByID = new Map(liveKeys.map(key => [key.model.id, key]));
    const rankedKeys = [...totals].filter(([, tokens]) => tokens > 0).sort((a, b) => b[1] - a[1])
      .map(([id]) => liveByID.get(id) ?? fallbackKey(byID.get(id) ?? { id, name: id, efforts: [], recommended: '' }, true));
    return [...rankedKeys, ...liveKeys.filter(key => (totals.get(key.model.id) ?? 0) <= 0)];
  };
  if (comparisons && currentDay && !visibleAll) {
    const subscription = rows[0]?.account?.subscriptionRef;
    const scope = all ? 'all' : subscription && subscription === rows[0]?.id && verified.has(subscription) ? subscription : undefined;
    const scopes = comparisons[range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d'];
    const ranked = scopes.find(entry => entry.scope === scope);
    if (ranked) {
      // The engine breaks ties by its default subscription order; the saved order is known only here. Each
      // subscription's own scope says which models it used.
      const named = (entry: typeof ranked.models[number]) => JSON.stringify([entry.model, entry.modelDisplay]);
      const places = new Map<string, number>();
      for (const own of scopes) {
        const position = positions.get(own.scope);
        if (position === undefined) continue;
        for (const entry of [...own.models, ...own.liveModels ?? []])
          places.set(named(entry), Math.min(places.get(named(entry)) ?? Infinity, position));
      }
      const star = (key: ModelKey) => Number(key.current !== null && key.current === key.model.recommended);
      const ordered = (entries: typeof ranked.models) => entries.flatMap(entry => {
        const published = byID.get(entry.model);
        const name = modelName(published?.name, entry.modelDisplay, locale);
        const model = published ?? { id: name.unlisted ? 'unlisted:' + name.name : 'unknown', name: name.name, efforts: [], recommended: '' };
        const current = entry.current?.effort;
        const ladder = publicationMatches && current && model.efforts.some(level => level.effort === current) ?
          comparisons.ladders.find(candidate => candidate.model === model.id && candidate.current === current && candidate.efforts.includes(current)) :
          undefined;
        const key = ladder && current ? { model, current, base: current, ladder } : fallbackKey(model);
        return [{ key, tokens: entry.tokens, position: places.get(named(entry)) ?? Infinity }];
      }).sort((a, b) => b.tokens - a.tokens || star(b.key) - star(a.key) || a.position - b.position).map(entry => entry.key);
      // liveModels have no measured usage yet. They follow the ranking, so the knob has them from the first minute.
      const rankedKeys = [...ordered(ranked.models), ...ordered(ranked.liveModels ?? [])];
      return complete(ranked.models.length ? rankedKeys : withUsageModels(rankedKeys));
    }
  }

  // Without a Go scope, the legacy feeds can still populate the model map and keys.
  const catalog = new Map<string, ModelKey['model']>(byID);
  const observedID = (id: string | null, display?: string) => {
    if (id && catalog.has(id)) return id;
    const name = modelName(undefined, display, locale);
    const observed = name.unlisted ? 'unlisted:' + name.name : 'unknown';
    if (!catalog.has(observed)) catalog.set(observed, { id: observed, name: name.name, efforts: [], recommended: '' });
    return observed;
  };
  const today = new Date(now);
  const daysBack = range === 'today' ? 0 : range === '7d' ? 6 : 29;
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysBack).getTime();
  // The aggregates were counted on the engine's day; they rank the models only while that day is the one shown.
  const usage = currentDay && data.history?.coverage === 'local-history' && data.history.usage?.measure === 'total-tokens' ?
    data.history.usage[range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d'] : undefined;
  const usages = new Map<string, { tokens: number; position: number }>();
  const addUsage = (model: string, tokens: number, position: number) => {
    const previous = usages.get(model);
    usages.set(model, { tokens: tokens + (previous?.tokens ?? 0),
      position: Math.min(previous?.position ?? Infinity, position) });
  };
  const scopedPositions = new Set<number>();
  const addScope = (position: number, observations: readonly WireCockpitUsageScopedModel[]) => {
    const ids = new Set<string>();
    for (const observation of observations) {
      const id = observedID(observation.model, observation.modelDisplay);
      const at = Date.parse(observation.lastObservedAt);
      if (!id || !(at >= since && at <= now)) continue;
      if (ids.has(id) && id !== 'unknown' && !id.startsWith('unlisted:')) continue;
      addUsage(id, observation.tokens, position);
      ids.add(id);
    }
    scopedPositions.add(position);
  };
  if (all && usage?.unboundModels) addScope(Infinity, usage.unboundModels);
  for (const scope of usage?.subscriptionProjects ?? []) {
    const position = positions.get(scope.subscriptionRef);
    if (position !== undefined && scope.models) addScope(position, scope.models);
  }
  const sessions = new Map<string, { model: string; at: number; tokens: number;
    rangeTokens?: number; position: number }>();
  const observations = [...usage?.sessions ?? [], ...data.details?.recentSessions ?? [], ...data.details?.sessions ?? []];
  const thread = (session: typeof observations[number]) => session.source + ':' + session.sessionRef;
  const bound = observations.filter(session => session.subscriptionRef !== null);
  const boundThreads = new Set(bound.map(thread));
  const visibleBoundThreads = new Set(bound.filter(session => positions.has(session.subscriptionRef!)).map(thread));
  for (const session of observations) {
    // The engine already admitted unbound sessions by source consent. They have no single-subscription attribution.
    const position = session.subscriptionRef === null && all ? Infinity :
      session.subscriptionRef === null ? undefined : positions.get(session.subscriptionRef);
    // Scoped aggregates own the ranking even when the model list is capped.
    if (position === undefined || scopedPositions.has(position) || ('modelApprox' in session && session.modelApprox)) continue;
    const threadID = thread(session);
    const duplicateBinding = position === Infinity && boundThreads.has(threadID);
    if (duplicateBinding && !visibleBoundThreads.has(threadID)) continue;
    const { lastObservedAt } = session;
    const model = observedID(session.model, session.modelDisplay);
    if (!model) continue;
    const at = Date.parse(lastObservedAt);
    if (!(at >= since && at <= now)) continue;
    // Older deliveries can name a different model in Where and in live details for the same
    // thread. Remember both published observations, while the session join below assigns tokens once.
    addUsage(model, 0, position);
    if (duplicateBinding) continue;
    const tokens = 'observedTotalTokens' in session ? session.observedTotalTokens : 'totalTokens' in session ? session.totalTokens : undefined;
    const id = position + ':' + threadID;
    const previous = sessions.get(id);
    if (!previous || previous.at <= at) {
      const same = previous?.model === model ? previous : undefined;
      // A history session carries range tokens. Prefer that count when the same session also has a live observation.
      const rangeTokens = 'tokens' in session ? session.tokens.total : same?.rangeTokens;
      sessions.set(id, { model, at, rangeTokens,
        tokens: rangeTokens ?? tokens ?? same?.tokens ?? 0, position });
    }
  }
  for (const session of sessions.values()) addUsage(session.model, session.tokens, session.position);
  const rankedKeys = [...usages].map(([id, use]) => ({ ...fallbackKey(catalog.get(id)!), ...use })).sort((a, b) =>
    b.tokens - a.tokens || a.position - b.position);
  return complete(rankedKeys.some(key => key.tokens > 0) ? rankedKeys : withUsageModels(rankedKeys));
}
