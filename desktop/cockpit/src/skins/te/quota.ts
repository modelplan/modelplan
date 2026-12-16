// SPDX-License-Identifier: MIT
import type { WireAccount, WireCockpitData, WireCockpitEffortLadder, WireCockpitPublicationModel, WireCockpitUsageScopedModel,
  WireQuotaDisplay, WireRow, WireWindow } from '../../../generated/wire.js';
import { cockpitMembers, hidesExactly, memberOrder, unavailableZCodeMember } from '../../members.js';
import { scopedWindow, withoutExpiredCredits } from '../../prototype-data-adapter.js';
import type { CockpitRange } from '../../range.js';
import { accountWorkingUntil } from '../../session-activity.js';

export const PAGE_SIZE = 4;
/** How long an activity record counts as running. The age of a quota reading is Go's (quotaDisplay), never compared here. */
export const STALE_MS = 10 * 60_000;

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
  const rows = cockpitMembers(data).map(({ key, row, account }) => quotaRow(key, row, account, now));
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
  return [...rows, ...consentRows.map(row => quotaRow('consent:' + row.id, row, undefined, now))]
    .sort((a, b) => rank(a) - rank(b));
}

function quotaRow(id: string, row: WireRow, account: WireAccount | undefined, now: number): QuotaRow {
  const observed = time(account?.observedAt);
  const display = quotaDisplay(row, account, now);
  const consent = display.state === 'consent', failed = display.state === 'failed';
  const stale = failed || display.state === 'stale';
  const windows = !account || consent ? [] : account.windows.map(wire => {
    const shown = display.windows.find(window => window.id === wire.id);
    return { wire, remaining: shown ? wire.remainingPercent : null, reset: time(wire.resetsAt),
      runOut: shown?.runsOutAt ? time(shown.runsOutAt) : null, full: !!shown && wire.full === true };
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
  return { id, row, workingUntil: workingUntil === null ? null : Math.min(workingUntil, signalDeadline), account: consent || !account ? undefined : withoutExpiredCredits(account, now), walletUntil: time(account?.credits?.displayUntil), display, consent, failed, stale, observed, windows };
}

export const planWide = (window: QuotaWindow): boolean => !scopedWindow(window.wire);

const windowOf = (row: QuotaRow, id?: string) => id === undefined ? undefined : row.windows.find(window => window.wire.id === id);

/** The plan-wide window that stops the user first. */
export const limitingWindow = (row: QuotaRow) => windowOf(row, row.display.limitingWindowId);

/** D794: the overview's short and long cell, and the tighter of the two. */
export const quotaCells = (row: QuotaRow) => ({
  fields: row.display.cells.map(cell => windowOf(row, cell.windowId)), tightest: windowOf(row, row.display.tightestWindowId),
});

/** A reading that still carries conclusions: not waiting, failed or old. */
export const readingCurrent = (row: QuotaRow): boolean =>
  !row.consent && !row.failed && !row.stale && row.account?.valueState === 'current';

export function quotaDeadline(rows: QuotaRow[], now: number): number | null {
  const next = Math.min(...rows.flatMap(row => [row.workingUntil ?? NaN, time(row.account?.nextChangeAt), row.walletUntil,
    ...(row.account ? row.account.quotaDisplay : row.row.quotaDisplay)?.map(entry => time(entry.from)) ?? [],
    ...row.windows.map(window => window.reset)])
    .filter(value => value > now));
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
  // Go ranks the All view (D791) without the hidden subscriptions it names. Until it names exactly the ones hidden here (an
  // older engine, a reply from before the change, a hidden member without a reference), All reads the visible rows instead.
  if (comparisons && currentDay && (!all || hidesExactly(data, comparisons.hiddenSubscriptions ?? []))) {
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
  return [...usages].map(([id, use]) => ({ model: catalog.get(id)!, current: null, ...use })).sort((a, b) =>
    b.tokens - a.tokens || a.position - b.position);
}
