// SPDX-License-Identifier: MIT
import type { WireAccount, WireCockpitData, WireCockpitEffortLadder, WireCockpitPublicationModel, WireCockpitUsageScopedModel,
  WireRow, WireWindow } from '../../../generated/wire.js';
import { cockpitMembers, memberOrder, unavailableZCodeMember } from '../../members.js';
import { currentWindow, runOutMinutes, scopedWindow, windowIsFull } from '../../prototype-data-adapter.js';
import type { CockpitRange } from '../../range.js';
import { accountWorkingUntil } from '../../session-activity.js';

export const PAGE_SIZE = 4;
export const STALE_MS = 10 * 60_000;
const RETAINED_AVAILABILITY_MS = 60 * 60_000;

export interface QuotaWindow {
  wire: WireWindow;
  remaining: number | null;
  reset: number;
  runOut: number | null;
  full: boolean;
}

export interface QuotaRow {
  id: string;
  row: WireRow;
  account?: WireAccount;
  consent: boolean;
  failed: boolean;
  stale: boolean;
  observed: number;
  workingUntil: number | null;
  windows: QuotaWindow[];
}

const time = (value?: string | null) => value ? Date.parse(value) : NaN;
const needsConsent = (row: WireRow) => row.state === 'needs_consent' || row.consent === 'denied' || row.consent === 'unset' || row.reason.code === 'consent_changed';

export function quotaRows(data: WireCockpitData, now: number, managedSubscriptions = false): QuotaRow[] {
  const rows = cockpitMembers(data).map(({ key, row, account }) => quotaRow(data, key, row, account, now));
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
  return [...rows, ...consentRows.map(row => quotaRow(data, 'consent:' + row.id, row, undefined, now))]
    .sort((a, b) => rank(a) - rank(b));
}

function quotaRow(data: WireCockpitData, id: string, row: WireRow, account: WireAccount | undefined, now: number): QuotaRow {
  const observed = time(account?.observedAt);
  const consent = needsConsent(row);
  const failure = account?.lastFailure?.code;
  const failed = !consent && (row.state === 'failed' || row.state === 'needs_keychain' || row.state === 'needs_action' ||
    (failure !== undefined && failure !== 'ok'));
  const stale = failed || row.state === 'stale' || account?.valueState === 'retained' ||
    (Number.isFinite(observed) && now - observed >= STALE_MS);
  const windows = !account || consent ? [] : account.windows.map(wire => {
    const reset = time(wire.resetsAt);
    const retained = account.valueState === 'retained';
    const current = !failed && row.state === 'fresh' &&
      !(time(row.expiresAt) <= now) && !(time(account.freshUntil) <= now) && currentWindow(account, wire, now);
    const remaining = retained || current ? wire.remainingPercent : null;
    const minutes = stale || !current ? null : runOutMinutes(data, row.id, account, wire, now, true);
    return { wire, remaining, reset, runOut: minutes === null ? null : now + minutes * 60_000,
      full: current && windowIsFull(data, row.id, account, wire, now) };
  });
  const workingUntil = !account || consent ? null : accountWorkingUntil({
    ...account,
    activity: account.activity?.filter(activity => {
      const record = time(activity.recordAt);
      return record <= now && now < record + STALE_MS;
    }),
  }, now, row);
  const signalDeadline = Math.max(...(account?.activity ?? []).filter(activity => activity.bindingVerified &&
    activity.subscriptionRef === account?.subscriptionRef && time(activity.recordAt) <= now)
    .map(activity => time(activity.recordAt) + STALE_MS));
  return { id, row, workingUntil: workingUntil === null ? null : Math.min(workingUntil, signalDeadline), account: consent ? undefined : account, consent, failed, stale, observed, windows };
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

export function quotaHomeSlots(windows: QuotaWindow[]) {
  const isShort = ({ wire }: QuotaWindow) => wire.role === 'session' || wire.role === 'daily' ||
    (wire.role === 'other' && wire.durationSeconds !== null && wire.durationSeconds <= 86_400);
  const usable = (window: QuotaWindow) => window.remaining !== null && !window.full;
  const rank = (a: QuotaWindow, b: QuotaWindow) => Number(usable(b)) - Number(usable(a)) || compareTightness(a, b);
  const fields = [true, false].map(short => {
    const options = windows.filter(window => isShort(window) === short);
    const primary = options.filter(planWide).sort(rank)[0];
    if (!primary) return undefined;
    return options.filter(window => !planWide(window) && usable(window) && rank(window, primary) < 0).sort(rank)[0] ?? primary;
  });
  return { fields, tightest: fields.filter((window): window is QuotaWindow => !!window && usable(window)).sort(compareTightness)[0] };
}

export function canUseQuotaReading(row: QuotaRow, now: number): boolean {
  const age = now - row.observed;
  return !row.failed && !row.consent && (!row.stale || (age >= 0 && age <= RETAINED_AVAILABILITY_MS));
}

export function glanceReadingCurrent(row: QuotaRow, now: number): boolean {
  return row.row.state === 'fresh' && !row.stale && !row.failed && !row.consent &&
    row.account?.valueState === 'current' && !(time(row.row.expiresAt) <= now) && !(time(row.account.freshUntil) <= now);
}

export function quotaDeadline(rows: QuotaRow[], now: number): number | null {
  const next = Math.min(...rows.flatMap(row => [row.workingUntil ?? NaN, row.observed + STALE_MS,
    row.observed + RETAINED_AVAILABILITY_MS + 1, time(row.row.expiresAt), time(row.account?.freshUntil), ...row.windows.flatMap(window =>
    [window.reset, time(window.wire.validUntil), window.runOut ?? NaN])]).filter(value => value > now));
  return Number.isFinite(next) ? next : null;
}

export interface ModelKey {
  model: Pick<WireCockpitPublicationModel, 'id' | 'name' | 'efforts' | 'recommended'>;
  current: string | null;
  ladder?: WireCockpitEffortLadder;
}

export function publishedModelLookup(details: WireCockpitData['details']) {
  const publication = [...details?.publishedModels ?? [], ...details?.publication?.models ?? []];
  return new Map(publication.map(model => [model.id, model]));
}

export type ModelGroupState = 'ready' | 'no_consent' | 'no_models';
/** Go's cockpit details modelGroup (P2-44, spec section 15). Typed here until the generated wire type reaches this branch. */
interface ModelGroupWire { state: ModelGroupState; providers: { rowId: string; models: string[] }[] }

/** The one answer for keys, small screen, tier lamps, stars and knob. No details at all reads as no consent. */
export function modelGroup(data: WireCockpitData | undefined): ModelGroupWire | undefined {
  const details = data?.details as (WireCockpitData['details'] & { modelGroup?: ModelGroupWire }) | undefined;
  if (!details) return { state: 'no_consent', providers: [] };
  return details.modelGroup;
}

export const modelGroupState = (data: WireCockpitData | undefined): ModelGroupState => modelGroup(data)?.state ?? 'ready';

/**
 * Spec section 15: the model keys are gated by the consented group here and nowhere else, so keys, the knob (no key, no
 * ladder), the stars and the tier lamps cannot disagree. Not ready: no keys. Ready: only models of consented providers
 * (all: the union; one subscription: its own provider). A model the publication does not list (unlisted:) comes from a
 * consent-fenced local history and stays.
 */
export function modelKeys(data: WireCockpitData, rows: QuotaRow[], range: CockpitRange, now: number, all: boolean, currentDay = true): ModelKey[] {
  const group = modelGroup(data);
  if (group && group.state !== 'ready') return [];
  const keys = ungatedModelKeys(data, rows, range, now, all, currentDay);
  if (!group) return keys;
  const allowed = new Set(group.providers.filter(provider => all || provider.rowId === rows[0]?.row.id).flatMap(provider => provider.models));
  return keys.filter(key => key.model.id.startsWith('unlisted:') || allowed.has(key.model.id));
}

function ungatedModelKeys(data: WireCockpitData, rows: QuotaRow[], range: CockpitRange, now: number, all: boolean, currentDay = true): ModelKey[] {
  const byID = publishedModelLookup(data.details);
  const comparisons = data.details?.effortComparisons;
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  if (comparisons && currentDay) {
    const subscription = rows[0]?.account?.subscriptionRef;
    const scope = all ? 'all' : subscription && subscription === rows[0]?.id && verified.has(subscription) ? subscription : undefined;
    const scopes = comparisons[range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d'];
    const ranked = scopes.find(entry => entry.scope === scope);
    if (ranked) {
      const publicationMatches = comparisons.publicationId === data.details?.publication?.publicationId;
      return ranked.models.flatMap(entry => {
        const model = byID.get(entry.model) ?? (entry.model === 'unknown' && entry.modelDisplay ?
          { id: 'unlisted:' + entry.modelDisplay, name: entry.modelDisplay, efforts: [], recommended: '' } : undefined);
        if (!model) return [];
        const current = entry.current?.effort;
        const ladder = publicationMatches && model.efforts.some(level => level.effort === current) ?
          comparisons.ladders.find(candidate => candidate.model === model.id && candidate.current === current) : undefined;
        return [{ model, current: ladder?.current ?? null, ladder }];
      });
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
  const usage = data.history?.coverage === 'local-history' && data.history.usage?.measure === 'total-tokens' ?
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
  return [...usages].map(([id, use]) => ({ model: catalog.get(id)!, current: null, ...use })).sort((a, b) =>
    b.tokens - a.tokens || a.position - b.position);
}
