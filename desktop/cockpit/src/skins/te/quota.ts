// SPDX-License-Identifier: MIT
import type { WireAccount, WireCockpitData, WireCockpitEffortLadder, WireCockpitPublicationModel, WireCockpitUsageScopedModel,
  WireQuotaDisplay, WireRow, WireWindow } from '../../../generated/wire.js';
import { cockpitMembers, hasHiddenMembers, memberOrder, unavailableZCodeMember } from '../../members.js';
import { beforeDisplayDeadline, currentWindow, forecastPace, runOutMinutes, scopedWindow, windowIsFull, withoutExpiredCredits } from '../../prototype-data-adapter.js';
import type { CockpitRange } from '../../range.js';
import { accountWorkingUntil } from '../../session-activity.js';
import { subscriptionUsageModelRows, usageSourceBindings } from './usage-data.js';

export const PAGE_SIZE = 4;
export const STALE_MS = 10 * 60_000;
const RETAINED_AVAILABILITY_MS = 60 * 60_000;

export interface QuotaWindow {
  wire: WireWindow;
  remaining: number | null;
  /** The display timeline may retain one window while another is current. */
  stale?: boolean;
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
  display?: WireQuotaDisplay;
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
const needsConsent = (row: WireRow) => row.state === 'needs_consent' || row.consent === 'denied' || row.consent === 'unset' || row.reason.code === 'consent_changed';

export function quotaRows(data: WireCockpitData, now: number, managedSubscriptions = false, glance = false): QuotaRow[] {
  const rows = cockpitMembers(data).map(({ key, row, account }) => quotaRow(data, key, row, account, now, glance));
  // The host's widget catalogue is the membership boundary. Pending tools belong in Subscriptions.
  if (managedSubscriptions) return rows.filter(({ row, account, consent, failed }) => {
    if (consent || row.state === 'unsupported') return false;
    const hasReading = account?.valueState === 'current' || account?.valueState === 'retained';
    if (row.state === 'off') return row.reason.code === 'ok' && hasReading;
    return !failed || hasReading || (account !== undefined && unavailableZCodeMember(row, account));
  });
  const consentRows = data.projection.rows.filter(row => needsConsent(row) && !rows.some(member => member.row === row));
  const order = memberOrder();
  const positions = new Map(data.projection.rows.map((row, index) => [row.id, index]));
  const rank = (row: QuotaRow) => {
    const index = order.indexOf(row.id);
    return index < 0 ? order.length + (positions.get(row.row.id) ?? 0) : index;
  };
  return [...rows, ...consentRows.map(row => quotaRow(data, 'consent:' + row.id, row, undefined, now, glance))]
    .sort((a, b) => rank(a) - rank(b));
}

function quotaRow(data: WireCockpitData, id: string, row: WireRow, account: WireAccount | undefined, now: number, glance: boolean): QuotaRow {
  const observed = time(account?.observedAt);
  const timeline = account ? account.quotaDisplay : row.quotaDisplay;
  const display = timeline?.filter(entry => !entry.from || time(entry.from) <= now).at(-1);
  const consent = needsConsent(row);
  const failure = account?.lastFailure?.code;
  const failed = !consent && (row.state === 'failed' || row.state === 'needs_keychain' || row.state === 'needs_action' ||
    (failure !== undefined && failure !== 'ok'));
  const retained = account?.valueState === 'retained';
  const legacyStale = retained ? row.reason.code === 'estimated' || !Number.isFinite(observed) || now < observed || now - observed >= STALE_MS :
    row.reason.code === 'estimated' || (Number.isFinite(observed) && now - observed >= STALE_MS);
  const stale = failed || (display ? display.state === 'stale' : legacyStale);
  const admitted = row.state === 'fresh' || row.state === 'stale';
  const windows = !account || consent ? [] : account.windows.map(wire => {
    const reset = time(wire.resetsAt);
    const verdict = display?.windows.find(window => window.id === wire.id);
    // The aggregate may be stale because another account is retained. Only the account's
    // own timeline decides which values are displayed and whether they are current.
    const current = !failed && admitted && (!display || verdict?.state === 'normal' || verdict?.state === 'used_up' || verdict?.state === 'runs_out') &&
      !(time(account.freshUntil) <= now) && currentWindow(account, wire, now);
    const shown = display ? !!verdict && verdict.state !== 'none' && verdict.state !== 'consent' &&
      (retained || account.valueState === 'current' && !failed && admitted) && beforeDisplayDeadline(wire, now) :
      (retained && beforeDisplayDeadline(wire, now)) || current;
    const remaining = shown ? wire.remainingPercent : null;
    const unknownReset = !wire.resetsAt;
    const minutes = (display && !unknownReset) || stale || !current ? null :
      runOutMinutes(data, row.id, account, wire, now, unknownReset);
    const forecastAt = minutes === null ? null : now + minutes * 60_000;
    // The gap list and Glance can use a forecast even when the Deck has no reset to compare against.
    const runOut = !current || (unknownReset && !glance) ? null :
      verdict?.state === 'runs_out' ? time(verdict.runsOutAt) : forecastAt;
    return { wire, remaining, stale: verdict?.state === 'stale', reset, runOut, forecastAt: unknownReset ? forecastAt : runOut,
      full: current && windowIsFull(data, row.id, account, wire, now), pace: stale || !current ? null : forecastPace(data, row.id, account, wire, now) };
  });
  const workingUntil = !account || consent || failed ? null : accountWorkingUntil({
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

export function slots(windows: QuotaWindow[]): (QuotaWindow | undefined)[] {
  const primary = (role: WireWindow['role'], duration: number) =>
    windows.find(window => window.wire.role === role && window.wire.durationSeconds === duration && planWide(window));
  const session = primary('session', 18_000), week = primary('weekly', 604_800);
  const other = windows.filter(window => window !== session && window !== week && window.remaining !== null)
    .sort((a, b) => (a.remaining ?? Infinity) - (b.remaining ?? Infinity))[0];
  return [session, week, other];
}

export const planWide = (window: QuotaWindow): boolean => !scopedWindow(window.wire);

function compareTightness(a: QuotaWindow, b: QuotaWindow) {
  return (a.remaining === 0 ? 0 : a.runOut ?? Infinity) - (b.remaining === 0 ? 0 : b.runOut ?? Infinity) ||
    (a.remaining ?? Infinity) - (b.remaining ?? Infinity);
}

export function limiting(windows: QuotaWindow[]): QuotaWindow | undefined {
  return windows.filter(window => planWide(window) && window.remaining !== null && !window.full).sort(compareTightness)[0];
}

export function quotaHomeSlots({ windows, display }: QuotaRow) {
  if (display) {
    const byID = (id: string | undefined) => id ? windows.find(window => window.wire.id === id) : undefined;
    return { fields: display.cells.map(cell => byID(cell.windowId)), tightest: byID(display.tightestWindowId) };
  }
  // Older replies have no engine display verdict.
  const isShort = ({ wire }: QuotaWindow) => wire.role === 'session' || wire.role === 'daily' ||
    (wire.role === 'other' && wire.durationSeconds !== null && wire.durationSeconds <= 86_400);
  const usable = (window: QuotaWindow) => window.remaining !== null && !window.full;
  const rank = (a: QuotaWindow, b: QuotaWindow) => Number(usable(b)) - Number(usable(a)) || compareTightness(a, b);
  const fields = [true, false].map(short => {
    const options = windows.filter(window => isShort(window) === short);
    const primary = options.filter(planWide).sort(rank)[0];
    if (!primary) return undefined;
    return options.filter(window => !planWide(window) && usable(window) && (window.remaining ?? 0) > 0 && rank(window, primary) < 0).sort(rank)[0] ?? primary;
  });
  return { fields, tightest: fields.filter((window): window is QuotaWindow => !!window && usable(window)).sort(compareTightness)[0] };
}

/** An all-failed conclusion can refer to grey readings only if one is still displayed. */
export function hasRetainedQuota(rows: readonly QuotaRow[]): boolean {
  return rows.some(row => row.account?.valueState === 'retained' && row.windows.some(window => window.remaining !== null));
}

export function canUseQuotaReading(row: QuotaRow, now: number): boolean {
  const age = now - row.observed;
  return !row.failed && !row.consent && (!row.stale || (age >= 0 && age <= RETAINED_AVAILABILITY_MS));
}

export function glanceReadingCurrent(row: QuotaRow, now: number): boolean {
  return !row.stale && !row.failed && !row.consent &&
    (row.row.state === 'fresh' || row.row.state === 'stale') &&
    (!row.display || row.display.state === 'normal' || row.display.state === 'used_up' || row.display.state === 'runs_out') &&
    row.account?.valueState === 'current' && !(time(row.account.freshUntil) <= now);
}

export function quotaDeadline(rows: QuotaRow[], now: number): number | null {
  const next = Math.min(...rows.flatMap(row => [row.workingUntil ?? NaN, row.observed + STALE_MS,
    row.observed + RETAINED_AVAILABILITY_MS + 1, time(row.row.expiresAt), time(row.account?.freshUntil), time(row.account?.nextChangeAt), row.walletUntil,
    ...((row.account ? row.account.quotaDisplay : row.row.quotaDisplay)?.map(entry => time(entry.from)) ?? []),
    ...row.windows.flatMap(window => [window.reset, time(window.wire.validUntil), time(window.wire.displayUntil), window.runOut ?? NaN])])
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
}

export function publishedModelLookup(details: WireCockpitData['details']) {
  const publication = [...details?.publishedModels ?? [], ...details?.publication?.models ?? []];
  // A model with only ranking metadata has no published effort levels.
  return new Map(publication.map(model => [model.id, model.efforts == null ? { ...model, efforts: [] } : model]));
}

export function modelKeys(data: WireCockpitData, rows: QuotaRow[], range: CockpitRange, now: number, all: boolean, currentDay = true): ModelKey[] {
  const byID = publishedModelLookup(data.details);
  const comparisons = data.details?.effortComparisons;
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const publicationMatches = comparisons?.publicationId === data.details?.publication?.publicationId;
  // All's Go ranking and current evidence include hidden members. Rank from visible observations instead
  // and use the public recommendation, which is independent of the hidden evidence.
  const visibleAll = all && hasHiddenMembers(data);
  const fallbackKey = (model: ModelKey['model'], fromUsage = false): ModelKey => {
    const recommended = model.efforts.find(level => level.effort === model.recommended)?.effort ?? null;
    const publishedLadder = publicationMatches ? comparisons?.fallbackLadders?.find(candidate =>
      candidate.model === model.id && !candidate.current && (candidate.baseline?.effort ?? null) === recommended) : undefined;
    const ladder = publishedLadder ?? ((fromUsage || visibleAll || !recommended) && model.efforts.length ?
      { model: model.id, current: '', efforts: model.efforts.map(level => level.effort), targets: [] } : undefined);
    const base = (publishedLadder?.baseline || visibleAll) && recommended && ladder?.efforts.includes(recommended) ? recommended : null;
    return { model, current: null, base, ladder };
  };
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
      // liveModels have no measured usage yet. They follow the ranking, so the knob has them from the first minute.
      const rankedKeys = [...ranked.models, ...ranked.liveModels ?? []].flatMap(entry => {
        const model = byID.get(entry.model) ?? (entry.model === 'unknown' && entry.modelDisplay ?
          { id: 'unlisted:' + entry.modelDisplay, name: entry.modelDisplay, efforts: [], recommended: '' } : undefined);
        if (!model) return [];
        const current = entry.current?.effort;
        const ladder = publicationMatches && current && model.efforts.some(level => level.effort === current) ?
          comparisons.ladders.find(candidate => candidate.model === model.id && candidate.current === current && candidate.efforts.includes(current)) :
          undefined;
        return ladder && current ? [{ model, current, base: current, ladder }] : [fallbackKey(model)];
      });
      return ranked.models.length ? rankedKeys : withUsageModels(rankedKeys);
    }
  }

  // Without a Go scope, the legacy feeds can still populate the model map and keys.
  const positions = new Map(rows.flatMap((row, index) =>
    row.account?.subscriptionRef && row.account.subscriptionRef === row.id && verified.has(row.id) ? [[row.id, index] as const] : []));
  const catalog = new Map<string, ModelKey['model']>(byID);
  const observedID = (id: string | null, display?: string) => {
    if (id && catalog.has(id)) return id;
    if ((id && id !== 'unknown') || !display) return;
    const unlisted = 'unlisted:' + display;
    if (!catalog.has(unlisted)) catalog.set(unlisted, { id: unlisted, name: display, efforts: [], recommended: '' });
    return unlisted;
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
      if (!id || !(at >= since && at <= now) || ids.has(id)) continue;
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
  return rankedKeys.some(key => key.tokens > 0) ? rankedKeys : withUsageModels(rankedKeys);
}
