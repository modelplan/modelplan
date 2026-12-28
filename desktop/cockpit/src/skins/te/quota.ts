// SPDX-License-Identifier: MIT
import { displayEffort, observedModelName } from '../../../shared/runtime/model-display.js';
import type { WireAccount, WireCockpitData, WireCockpitEffortLadder, WireCockpitPublicationModel, WireCockpitUsageScopedModel,
  WireQuotaDisplay, WireRow, WireWindow } from '../../../generated/wire.js';
import { teMonth } from '../../strings/te/quota.js';
import { cockpitMembers, hasHiddenMembers, hidesExactly, isHiddenTool, memberOrder, unavailableMember } from '../../members.js';
import { sessionAdmittedBy } from '../../session-binding.js';
import { historyRunningUntil } from '../../session-activity.js';
import { beforeDisplayDeadline, forecastPace, runOutMinutes, scopedWindow, withoutExpiredCredits } from '../../prototype-data-adapter.js';
import { memberModelList } from '../../plan-models.js';
import { providerCatalogue } from '../../../generated/providers.js';
import type { CockpitRange } from '../../range.js';
import { accountWorkingUntil } from '../../session-activity.js';
import { localCountWindows, subscriptionUsageModelRows, usageSourceBindings } from './usage-data.js';

export const PAGE_SIZE = 4;
/** The four physical subscription keys repeat on each page. */
export const subscriptionKeyNumber = (index: number) => index % PAGE_SIZE + 1;
/** How long an activity record counts as running. The age of a quota reading is Go's (quotaDisplay), never compared here. */
export const STALE_MS = 10 * 60_000;

export interface QuotaWindow {
  wire: WireWindow;
  remaining: number | null;
  /** A kept window can be stale even when the account has a current reading in another window. */
  stale: boolean;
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

/** Use the same physical key on the row, strip and alert when the tool and plan both coincide. */
export function sharedKeySuffix(rows: readonly QuotaRow[], row: QuotaRow, local: (name: WireRow['name']) => string) {
  if (!row.account) return '';
  const plan = row.account.plan.name ? local(row.account.plan.name) : '';
  const shared = rows.some(other => other !== row && other.row.id === row.row.id && other.account &&
    (other.account.plan.name ? local(other.account.plan.name) : '') === plan);
  return shared ? ' ' + subscriptionKeyNumber(rows.indexOf(row)) : '';
}

/** #2607: a subscription's monthly quota. ZCode's MCP call count is monthly too, but it is a count of its own. */
export const monthlyQuota = (window: WireWindow): boolean => window.role === 'monthly' && window.limitKey !== 'mcp';
const mcpCount = (window: WireWindow): boolean => window.role === 'monthly' && window.limitKey === 'mcp';

function legacyQuotaCells(windows: WireWindow[]): WireQuotaDisplay['cells'] {
  const rank = (a: WireWindow, b: WireWindow) => Number(a.full === true) - Number(b.full === true) ||
    (a.remainingPercent ?? Infinity) - (b.remainingPercent ?? Infinity);
  return [true, false].map(short => {
    const options = windows.filter(window => isShort(window) === short).sort(rank);
    const primary = options.find(window => !scopedWindow(window));
    if (!primary) return {};
    const tighterScope = options.find(window => scopedWindow(window) && !window.full && (window.remainingPercent ?? 0) > 0 && rank(window, primary) < 0);
    return { windowId: (tighterScope ?? primary).id };
  });
}

/** The entry of Go's timeline that holds at `now`. Without one (an engine before quotaDisplayV1) kept values stay, but no conclusion. */
export function quotaDisplay(row: WireRow, account: WireAccount | undefined, now: number): WireQuotaDisplay {
  const timeline = (account ? account.quotaDisplay : row.quotaDisplay) ?? [];
  const entry = timeline.filter(entry => !entry.from || time(entry.from) <= now).at(-1);
  if (entry) return entry;
  const consent = row.state === 'needs_consent' || row.consent === 'denied' || row.consent === 'unset' || row.reason.code === 'consent_changed';
  const kept = consent ? [] : (account?.windows ?? [])
    .filter(window => window.remainingPercent !== null && beforeDisplayDeadline(window, now));
  return {
    state: consent ? 'consent' : account && account.valueState !== 'none' ? 'stale' : 'none',
    available: false, payAsYouGo: false, readingUsable: false, order: '',
    cells: legacyQuotaCells(kept), windows: kept.map(({ id }) => ({ id, state: 'stale' })),
  };
}

export const isShort = ({ role, durationSeconds }: WireWindow) => role === 'session' || role === 'daily' ||
  (role === 'other' && typeof durationSeconds === 'number' && durationSeconds <= 86_400);

/** Go's order of windows (quota_display.go): a limit before an overage, then the one that stops the user first, then the
 *  least left; of two used-up ones the last to come back, an unknown reset being later than any known one. */
export function stopsFirst(a: QuotaWindow, b: QuotaWindow): number {
  const horizon = (window: QuotaWindow) => window.remaining === 0 ? 0 : window.runOut ?? Infinity;
  const back = (window: QuotaWindow) => Number.isFinite(window.reset) ? window.reset : Infinity;
  const compare = (x: number, y: number) => x === y ? 0 : x < y ? -1 : 1;
  return Number(a.full) - Number(b.full) || compare(horizon(a), horizon(b)) || compare(a.remaining!, b.remaining!) ||
    (a.remaining === 0 ? compare(back(b), back(a)) : 0);
}

/** #2607: Go counts the MCP calls as one more limit of the plan. Here they never take the main number or the second column,
 *  and using them up does not stop the subscription. Of a used-up week and month the column holds the last to come back. */
function planDisplay(display: WireQuotaDisplay, windows: readonly QuotaWindow[]): WireQuotaDisplay {
  const shown = windows.filter(window => window.remaining !== null);
  const count = shown.filter(window => mcpCount(window.wire));
  const plan = shown.filter(planWide).sort(stopsFirst);
  const held = shown.find(window => window.wire.id === display.cells[1]?.windowId);
  const isCount = (id?: string) => count.some(window => window.wire.id === id);
  let { cells, tightestWindowId } = display;
  if (held && (isCount(held.wire.id) || planWide(held) && held.remaining === 0)) {
    const primary = plan.find(window => !isShort(window.wire));
    // As in Go, a one-time grant (#2866) is never the tighter window: it lapses and limits nothing.
    const scoped = primary && shown.filter(window => scopedWindow(window.wire) && lapsesAt(window) === Infinity && !isShort(window.wire) && !window.full && window.remaining! > 0)
      .sort(stopsFirst)[0];
    const long = scoped && stopsFirst(scoped, primary) < 0 ? scoped : primary;
    if (long !== held) {
      cells = [cells[0], long ? { windowId: long.wire.id, ...(long === scoped ? { scoped: true } : {}) } : {}];
      tightestWindowId = shown.filter(window => !window.full && cells.some(cell => cell.windowId === window.wire.id)).sort(stopsFirst)[0]?.wire.id;
    }
  }
  if (!count.length) return cells === display.cells ? display : { ...display, cells, tightestWindowId };
  // A count alone says nothing about the plan: neither available nor used up.
  if (!plan.length) return { ...display, cells, tightestWindowId, limitingWindowId: undefined, available: false, readingUsable: false,
    state: ['used_up', 'runs_out'].includes(display.state) ? 'normal' : display.state, availabilityNotice: undefined,
    headline: isCount(display.headline?.windowId) ? undefined : display.headline };
  const limit = plan.find(window => !window.full);
  const limitingWindowId = isCount(display.limitingWindowId) ? limit?.wire.id : display.limitingWindowId;
  const available = display.available || display.readingUsable && plan.every(window => window.full || window.remaining! > 0);
  const state = !['normal', 'used_up', 'runs_out'].includes(display.state) || !isCount(display.limitingWindowId) ? display.state :
    display.windows.find(window => window.id === limitingWindowId)?.state ?? 'normal';
  return { ...display, cells, tightestWindowId, limitingWindowId, available, state,
    availabilityNotice: available && !display.available ? undefined : display.availabilityNotice };
}

/** The account's last read failed. The wire also carries the code "ok" for a read that did not. */
export const lastReadFailed = (account: WireAccount | undefined): boolean => (account?.lastFailure?.code ?? 'ok') !== 'ok';

export function quotaRows(data: WireCockpitData, now: number, managedSubscriptions = false): QuotaRow[] {
  // D943: once a kept reading runs out after a failed read there is no number to show, so the place goes with it.
  const rows = cockpitMembers(data).map(({ key, row, account }) => quotaRow(data, key, row, account, now))
    .filter(({ row, account, display }) => !(display.state === 'none' && account?.quotaDisplay?.length &&
      (lastReadFailed(account) || ['failed', 'needs_action', 'needs_keychain'].includes(row.state))));
  // The host's widget catalogue is the membership boundary. Pending tools belong in Subscriptions.
  if (managedSubscriptions) return rows.filter(({ row, account, consent, failed }) => {
    if (account !== undefined && unavailableMember(account)) return true;
    if (consent || row.state === 'unsupported') return false;
    const hasReading = account?.valueState === 'current' || account?.valueState === 'retained';
    if (row.state === 'off') return row.reason.code === 'ok' && hasReading;
    return !failed || hasReading;
  });
  const consentRows = data.projection.rows.filter(row => !isHiddenTool(row.id) && quotaDisplay(row, undefined, now).state === 'consent' && !rows.some(member => member.row === row));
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
  const verdict = quotaDisplay(row, account, now);
  const consent = verdict.state === 'consent', failed = verdict.state === 'failed';
  const stale = failed || verdict.state === 'stale';
  // A monthly quota is always "month"; two of them in one subscription (Kiro) keep the names that tell them apart.
  const months = account?.windows.filter(window => monthlyQuota(window) && !scopedWindow(window)) ?? [];
  const windows = !account || consent ? [] : account.windows.map(source => {
    const wire = months.length === 1 && source === months[0] ? { ...source, label: { en: teMonth.en, zh: teMonth['zh-CN'] } } : source;
    const shown = verdict.windows.find(window => window.id === wire.id);
    const kept = shown?.state === 'stale' || shown?.state === 'failed';
    const unknownReset = !wire.resetsAt;
    // Go claims no early run-out without a known reset, so no surface writes one then. Only the gap list still reads the
    // engine's own forecast for a window with no reset (rulings 12-16); it is read here, never judged.
    const minutes = !unknownReset || !shown || stale || kept ? null : runOutMinutes(data, row.id, account, wire, now, true);
    const forecastAt = minutes === null ? null : now + minutes * 60_000;
    const runOut = shown?.state === 'runs_out' && shown.runsOutAt ? time(shown.runsOutAt) : null;
    return { wire, remaining: shown ? wire.remainingPercent : null, stale: kept, reset: time(wire.resetsAt), runOut,
      forecastAt: unknownReset ? forecastAt : runOut, full: !!shown && wire.full === true,
      pace: stale || kept || !shown ? null : forecastPace(data, row.id, account, wire, now) };
  });
  const display = planDisplay(verdict, windows);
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

/** When a one-time grant (Kiro bonus credits) lapses; Infinity for every other window. The engine gives a grant the role
 * `other` and no reset, so a session, weekly or monthly window whose reset is unknown stays "Time unknown". */
export const lapsesAt = (window: QuotaWindow): number =>
  window.wire.role === 'other' && window.wire.expiresAt && !window.wire.resetsAt ? time(window.wire.expiresAt) : Infinity;

/** #3206: the engine's headline when one subscription is in view and it has no plan window to speak of. Go picks the
 *  quota and writes the words. */
export const headlineOf = (scope: readonly QuotaRow[]) => scope.length === 1 ? scope[0]!.display.headline : undefined;
/** A quota of the whole plan: not one of a model or a pool, and not ZCode's MCP call count. */
export const planWide = (window: QuotaWindow): boolean => !scopedWindow(window.wire) && !mcpCount(window.wire);

/** The plan has monthly quotas and no other: seven days show nothing of it, so its page stands on 30 days (#2607). */
export function monthlyOnly(row: QuotaRow): boolean {
  const plan = row.windows.filter(window => planWide(window) && window.remaining !== null);
  return !row.consent && !row.failed && plan.length > 0 && plan.every(window => monthlyQuota(window.wire));
}

type CellsOf = (row: QuotaRow) => ReadonlyArray<QuotaWindow | undefined>;
const displayCells: CellsOf = row => quotaCells(row).fields;

/** What the second column holds on this page: the week, the month, or both. */
export function longColumn(rows: readonly QuotaRow[], cells = displayCells): 'week' | 'month' | 'both' {
  const long = rows.flatMap(row => { const window = cells(row)[1]; return window && planWide(window) && window.remaining !== null ? [window] : []; });
  const months = long.filter(window => monthlyQuota(window.wire)).length;
  return !months ? 'week' : months === long.length ? 'month' : 'both';
}

/** When the subscription is back within quota: the last reset among its exhausted plan windows, and only when each of them
 * has a current reading, may run over and names a future reset (#2013). */
export function returnsWithinQuota(row: QuotaRow, now: number): number | undefined {
  const exhausted = row.windows.filter(window => planWide(window) && window.remaining === 0);
  if (!exhausted.length || !readingCurrent(row) || exhausted.some(window =>
    window.stale || !window.full || !Number.isFinite(window.reset) || window.reset <= now)) return undefined;
  return Math.max(...exhausted.map(window => window.reset));
}

const windowOf = (row: QuotaRow, id?: string) => id === undefined ? undefined : row.windows.find(window => window.wire.id === id);

/** The plan-wide window the user is shown: the one that stops them first, held for ten minutes after a switch (P2-52). */
export const displayedWindow = (row: QuotaRow) => windowOf(row, row.display.limitingWindowId);

/** D794: the overview's short and long cell, and the tighter of the two. */
export const quotaCells = (row: QuotaRow) => ({
  fields: row.display.cells.map(cell => windowOf(row, cell.windowId)), tightest: windowOf(row, row.display.tightestWindowId),
});

/** A column of plan readings (0: the short one, 1: the long one) is titled only when one of these rows has a reading in it. */
export const columnRead = (rows: readonly QuotaRow[], index: number, cells = displayCells) => rows.some(row =>
  !row.consent && row.account?.kind !== 'api' && (cells(row)[index]?.remaining ?? null) !== null);

/** A reading that still carries conclusions: not waiting, failed or old, and not a kept one. */
export const readingCurrent = (row: QuotaRow): boolean =>
  !row.consent && !row.failed && !row.stale && row.account?.valueState === 'current';

export function quotaDeadline(rows: QuotaRow[], now: number): number | null {
  const next = Math.min(...rows.flatMap(row => [row.workingUntil ?? NaN, time(row.account?.nextChangeAt), row.walletUntil,
    ...(row.account ? row.account.quotaDisplay : row.row.quotaDisplay)?.map(entry => time(entry.from)) ?? [],
    ...row.windows.flatMap(window => [window.reset, window.runOut ?? NaN, time(window.wire.displayUntil)])])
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
  chartExcluded?: boolean;
  /** No subscription in scope offers it: listed only because "show all models" is on. */
  extra?: boolean;
  /** Left out by a capped ranking, so it may have been used: compared as `unused`, but never said to be. */
  useUnknown?: boolean;
  unlisted?: boolean;
}

// D391: a session can name its own tool. A model without a subscription of its own needs evidence
// from a visible subscription, even when the engine has already ranked it under All.
export function modelAdmission(data: WireCockpitData, rows: readonly QuotaRow[], all: boolean) {
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const refs = new Set(rows.filter(row => !row.consent && row.account?.subscriptionRef === row.id && verified.has(row.id)).map(row => row.id));
  const members = all && data.projection ?
    cockpitMembers(data).filter(member => rows.some(row => !row.consent && row.id === member.key)) : [];
  const usage = data.history?.coverage === 'local-history' ? data.history.usage : undefined;
  const windows = [usage?.today, usage?.recent7d, usage?.recent30d];
  const observations = [...data.details?.sessions ?? [], ...data.details?.recentSessions ?? [],
    ...windows.flatMap(window => window?.sessions ?? [])];
  // An older unbound record can be the same thread as a live session with a verified binding.
  const thread = (entry: { source: string; sessionRef?: string }) => entry.source + ':' + entry.sessionRef;
  const hiddenThreads = new Set(observations
    .filter(entry => entry.subscriptionRef !== null && !refs.has(entry.subscriptionRef)).map(thread));
  const session = (entry: { source: string; subscriptionRef: string | null; sessionRef?: string }) => {
    if (entry.subscriptionRef !== null) return refs.has(entry.subscriptionRef);
    if (entry.sessionRef && hiddenThreads.has(thread(entry))) return false;
    return all && sessionAdmittedBy(members, entry);
  };
  const byID = publishedModelLookup(data.details);
  const carriers = rows.flatMap(row => row.row && row.account?.subscriptionRef === row.id && verified.has(row.id) ? [{
    makerIDs: providerCatalogue.providers.find(provider => provider.id === row.row.id)?.defaultMakers ?? [],
    models: data.details?.subscriptions ? memberModelList(data, row.row.id, row.account.plan?.id, row.account.subscriptionRef) : null,
  }] : []);
  const carriesModel = (carrier: typeof carriers[number], model: WireCockpitPublicationModel) =>
    carrier.models ? carrier.models.has(model.id) : (carrier.makerIDs as readonly string[]).includes(model.developerId);
  const carried = (model: WireCockpitPublicationModel) => carriers.some(carrier => carriesModel(carrier, model));
  // Positive evidence: what was seen in an admitted session, and what a visible subscription's own scope or history
  // lists. A listed model counts also when that list is cut or another subscription has no scope.
  const comparisons = data.details?.effortComparisons;
  const evidence: readonly { model: string | null; modelDisplay?: string }[] = [
    ...observations.filter(entry => session(entry) && !('modelApprox' in entry && entry.modelApprox)),
    ...[comparisons?.today, comparisons?.recent7d, comparisons?.recent30d].flatMap(scopes => scopes ?? [])
      .filter(scope => refs.has(scope.scope)).flatMap(scope => [...scope.models, ...scope.liveModels ?? []]),
    ...windows.flatMap(window => window?.subscriptionProjects ?? [])
      .filter(scope => refs.has(scope.subscriptionRef)).flatMap(scope => scope.models ?? []),
  ];
  const allTicked = !all || !data.projection || data.projection.rows.every(row => !row.accounts.length ||
    row.surfaces.includes('dock') && row.accounts.every(account => members.some(member => member.account === account)));
  // hidesExactly checks the Dock's hidden members. A subscription outside the Dock
  // has no such entry, so the engine's All ranking still needs the admission check.
  const completeDock = !all || !data.projection || data.projection.rows.every(row => !row.accounts.length || row.surfaces.includes('dock'));
  /** Whether a model without a subscription of its own may be shown. */
  const shown = (entry: { model: string; modelDisplay?: string }) => {
    if (!all || !members.length) return false;
    const model = byID.get(entry.model);
    if (model && carried(model)) return true;
    // An imported count may have a source binding but no session or matching developer id.
    if (allTicked && windows.some(window => window?.unboundModels?.some(item => item.model === entry.model) &&
      window.bindings?.some(binding => binding.subscriptionRef === null && session(binding)))) return true;
    if (evidence.some(item => item.model === entry.model && (model || item.modelDisplay === entry.modelDisplay))) return true;
    // With every tool ticked, an unlisted or unscored name may survive only in the aggregate.
    return !model?.efforts.length && allTicked;
  };
  // A window's total without a subscription names no source per model. One source that may not be seen, or a hidden
  // member, therefore closes the whole total (undefined); admitted unbound sessions still speak for themselves.
  const unbound = (window: typeof windows[number]) => !window?.unboundModels || hasHiddenMembers(data) ||
    !(window.bindings ?? []).every(binding => binding.subscriptionRef !== null || session(binding)) ? undefined :
    window.unboundModels.filter(shown);
  // The engine's All entry adds up every subscription. While one is off the Dock, none of its tokens, levels or dates
  // may be read: All is then what the visible subscriptions' own scopes list.
  const ranking = (period: 'today' | 'recent7d' | 'recent30d', scope: string | undefined) => {
    const scopes = comparisons?.[period] ?? [];
    const engine = scopes.find(entry => entry.scope === scope);
    if (!engine || scope !== 'all' || completeDock) return engine;
    const own = scopes.filter(entry => refs.has(entry.scope));
    type Entry = (typeof own)[number]['models'][number];
    const later = (a: Entry['current'], b: Entry['current']) =>
      !a || (b && Date.parse(b.observedAt) > Date.parse(a.observedAt)) ? b : a;
    const merged = (entries: readonly Entry[]) => [...entries.reduce((found, entry) => {
      const id = JSON.stringify([entry.model, entry.modelDisplay]);
      const previous = found.get(id);
      return found.set(id, previous ?
        { ...previous, tokens: previous.tokens + entry.tokens, current: later(previous.current, entry.current) } : entry);
    }, new Map<string, Entry>()).values()];
    const models = merged(own.flatMap(entry => entry.models));
    const measured = new Set(models.map(entry => JSON.stringify([entry.model, entry.modelDisplay])));
    return { ...engine, models,
      liveModels: merged(own.flatMap(entry => entry.liveModels ?? []))
        .filter(entry => !measured.has(JSON.stringify([entry.model, entry.modelDisplay]))),
      otherModels: own.reduce((sum, entry) => sum + (entry.otherModels ?? 0), 0) };
  };
  return { refs, session, unbound, ranking, completeDock, byID, carriers, carriesModel, carried, thread };
}

/** Keep the current selection while it is listed; otherwise prefer live activity, then the most recent use. */
export function selectedModelID(previous: string, keys: readonly ModelKey[], data: WireCockpitData,
  rows: readonly QuotaRow[], all: boolean, now: number): string {
  if (keys.some(key => key.model.id === previous)) return previous;
  const listed = new Set(keys.map(key => key.model.id));
  const { refs, session: admitted, unbound, ranking } = modelAdmission(data, rows, all);
  let latest = '', latestAt = -Infinity, running = '', runningAt = -Infinity;
  const observe = (model: string | null, display: string | undefined, timestamp: string, live = false) => {
    const name = observedModelName(null, display);
    const id = model === 'unknown' || !model ? name.kind === 'unlisted' ? 'unlisted:' + name.name : '' : model;
    const at = Date.parse(timestamp);
    if (!listed.has(id) || !Number.isFinite(at) || at > now) return;
    if (at > latestAt) { latest = id; latestAt = at; }
    if (live && at > runningAt) { running = id; runningAt = at; }
  };
  for (const session of data.details?.sessions ?? []) {
    if (admitted(session)) observe(session.model, session.modelDisplay, session.lastObservedAt, session.state === 'running');
  }
  for (const session of data.details?.recentSessions ?? []) {
    if (admitted(session) && !session.modelApprox) observe(session.model, session.modelDisplay, session.lastObservedAt);
  }
  const usage = data.history?.coverage === 'local-history' && data.history.usage?.measure === 'total-tokens' ? data.history.usage : undefined;
  const history = usage?.recent30d;
  // As on Where (#2977): a detail row for this session and subscription decides; without one the history flag runs.
  const detailed = new Map((data.details?.sessions ?? []).map(session => [session.sessionRef, session.subscriptionRef]));
  for (const session of [usage?.today, usage?.recent7d, history].flatMap(window => window?.sessions ?? [])) {
    if (admitted(session) && !session.modelApprox) observe(session.model, session.modelDisplay, session.lastObservedAt,
      detailed.get(session.sessionRef) !== session.subscriptionRef && historyRunningUntil(session, now) !== null);
  }
  for (const scope of history?.subscriptionProjects ?? []) {
    if (refs.has(scope.subscriptionRef)) for (const model of scope.models ?? []) observe(model.model, model.modelDisplay, model.lastObservedAt);
  }
  for (const model of unbound(history) ?? []) observe(model.model, model.modelDisplay, model.lastObservedAt);
  // As in modelKeys, Go's "all" scope counts only when it left out exactly the subscriptions hidden here.
  const scope = all && hidesExactly(data, data.details?.effortComparisons?.hiddenSubscriptions ?? []) ? 'all' :
    !all && refs.size === 1 ? rows[0]?.id : undefined;
  const ranked = ranking('recent30d', scope);
  for (const model of [...ranked?.models ?? [], ...ranked?.liveModels ?? []]) {
    if (model.current) observe(model.model, model.modelDisplay, model.current.observedAt);
  }
  return running || latest || keys[0]?.model.id || '';
}

/** A fallback is a comparison reference, never an observed or recommended tier. */
export function unusedEffort(key: ModelKey | undefined): string | null {
  if (!key || key.current || key.model.recommended || key.model.efforts.some(level => level.star)) return null;
  return displayEffort(key.model.efforts, key.model.recommended).effort?.effort ?? null;
}

export function publishedModelLookup(details: WireCockpitData['details']) {
  const publication = [...details?.publishedModels ?? [], ...details?.publication?.models ?? []];
  // A model with only ranking metadata has no published effort levels.
  return new Map(publication.map(model => [model.id, model.efforts == null ? { ...model, efforts: [] } : model]));
}

export function modelKeys(data: WireCockpitData, rows: QuotaRow[], range: CockpitRange, now: number, all: boolean, currentDay = true, includeUnused = false, showAllModels = false, compareAll = false): ModelKey[] {
  const hasSubscription = rows.some(row => !row.consent && row.account);
  const { refs, session: admitted, unbound, ranking, completeDock, byID, carriers, carriesModel, carried, thread } = modelAdmission(data, rows, all);
  // A reader without a quota route can report counts alongside another tool's subscription (#1863).
  const localCounts = currentDay && (all || rows[0]) ?
    localCountWindows(data, rows, all ? undefined : rows[0], range).filter(({ source }) => {
      if (admitted(source)) return true;
      if (!all || source.subscriptionRef !== null) return false;
      const provider = providerCatalogue.providers.find(p => (p.countSources as readonly string[]).includes(source.source));
      return provider && !provider.routeIds.length && !isHiddenTool(provider.id) &&
        !data.projection.rows.some(row => row.id === provider.id && row.accounts.length);
    }) : [];
  if (!hasSubscription && !localCounts.length) return [];
  const comparisons = data.details?.effortComparisons;
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const publicationMatches = comparisons?.publicationId === data.details?.publication?.publicationId;
  // Go ranks All without the hidden subscriptions it names. Until it names exactly the ones hidden here (an older engine,
  // a reply from before the change, a hidden member without a reference), rank from visible observations instead
  // and use the public recommendation, which is independent of the hidden evidence.
  const visibleAll = all && !hidesExactly(data, comparisons?.hiddenSubscriptions ?? []);
  const fallbackKey = (model: ModelKey['model'], fromUsage = false): ModelKey => {
    const recommended = model.efforts.find(level => level.effort === model.recommended)?.effort ?? null;
    const fallback = unusedEffort({ model, current: null, base: null });
    const publishedLadder = publicationMatches ? comparisons?.fallbackLadders?.find(candidate =>
      candidate.model === model.id && !candidate.current && ((candidate.baseline?.effort ?? null) === recommended ||
        (!!fallback && candidate.baseline?.effort === fallback))) : undefined;
    const ladder = publishedLadder ?? ((fromUsage || visibleAll || !recommended) && model.efforts.length ?
      { model: model.id, current: '', efforts: model.efforts.map(level => level.effort), targets: [] } : undefined);
    const baseline = publishedLadder?.baseline?.effort ?? (visibleAll ? recommended : null);
    const base = baseline && ladder?.efforts.includes(baseline) ? baseline : null;
    return { model, current: null, base, ladder };
  };
  const withCatalogueModels = (used: ModelKey[], usageComplete: boolean) => {
    if (!includeUnused) return used;
    const offered = (model: WireCockpitPublicationModel) => carriers.length > 0 && (showAllModels || carried(model));
    // A legacy feed with no explicit roster cannot establish that a recorded model has been retired.
    const rosterKnown = carriers.length > 0 && carriers.every(carrier => carrier.models !== null);
    const listed = used.map(key => !rosterKnown || !byID.has(key.model.id) || carried(byID.get(key.model.id)!) ? key :
      offered(byID.get(key.model.id)!) ? { ...key, extra: true } : { ...key, chartExcluded: true });
    // An omitted catalogue model may have used or live evidence that did not fit on the wire, so the roster ends here.
    // A comparison still weighs every offered model: it asks for the rest, which come marked as of unknown use.
    // A local count lists at most 64 models (the wire bound), so a full list may have left out one that was used.
    const localCut = localCounts.some(({ window }) => window.models.length >= 64);
    const complete = usageComplete && !localCut;
    if (!complete && !compareAll) return listed;
    const usedIDs = new Set(used.map(key => key.model.id));
    const ability = (model: ModelKey['model']) => displayEffort(model.efforts, model.recommended).effort?.ability ?? -Infinity;
    const ordered = [...byID.values()].filter(offered).sort((a, b) => ability(b) - ability(a));
    const strongest = new Set(carriers.flatMap(carrier => {
      const model = ordered.find(entry => carriesModel(carrier, entry) && displayEffort(entry.efforts, entry.recommended).isStar);
      return model ? [model.id] : [];
    }));
    const unused = ordered.filter(model => !usedIDs.has(model.id))
      .sort((a, b) => Number(strongest.has(b.id)) - Number(strongest.has(a.id)))
      .map(model => ({ ...fallbackKey(model), unused: true, ...(complete ? {} : { useUnknown: true }),
        ...(carried(model) ? {} : { extra: true }) }));
    return [...listed, ...unused];
  };
  const unlistedModel = (display?: string) => {
    const observed = observedModelName(null, display);
    return observed.kind === 'unlisted' ? {
      id: 'unlisted:' + observed.name, name: observed.name, efforts: [], recommended: '',
    } : undefined;
  };
  // Like Usage, this ranks source-wide totals for the current verified binding. They supply no session or effort evidence.
  const withUsageModels = (liveKeys: ModelKey[]) => {
    if (all || !currentDay || !rows[0] || data.history?.usage?.[range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d']?.bindings) return liveKeys;
    const totals = new Map<string, number>();
    for (const entry of subscriptionUsageModelRows(usageSourceBindings(data, rows), range, rows[0].id)) {
      totals.set(entry.model, (totals.get(entry.model) ?? 0) + entry.pricedTokens + entry.unpricedTokens);
    }
    const liveByID = new Map(liveKeys.map(key => [key.model.id, key]));
    const rankedKeys = [...totals].filter(([, tokens]) => tokens > 0).sort((a, b) => b[1] - a[1])
      .map(([id]) => liveByID.get(id) ?? fallbackKey(byID.get(id) ?? { id, name: id, efforts: [], recommended: '' }, true));
    return [...rankedKeys, ...liveKeys.filter(key => (totals.get(key.model.id) ?? 0) <= 0)];
  };
  // Count-only observations have their own measures and no effort evidence.
  // Keep the performance ranking order, and include any additional published
  // models without combining unlike token measures into the ranking.
  const withLocalKeys = (keys: ModelKey[]) => {
    const ids = new Set(keys.map(key => key.model.id));
    for (const { window } of localCounts) {
      for (const observation of window.models) {
        const model = byID.get(observation.model);
        if (model && !ids.has(model.id)) { keys.push(fallbackKey(model)); ids.add(model.id); }
      }
    }
    return keys;
  };
  // Each subscription's place on screen, for the tie order on both paths below: most used first; on equal use the key
  // showing ★ (current effort is the recommended one) first, then subscription order.
  const positions = new Map(rows.flatMap((row, index) =>
    row.account?.subscriptionRef && row.account.subscriptionRef === row.id && verified.has(row.id) ? [[row.id, index] as const] : []));
  const today = new Date(now);
  const daysBack = range === 'today' ? 0 : range === '7d' ? 6 : 29;
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysBack).getTime();
  const period = range === 'today' ? 'today' : range === '7d' ? 'recent7d' : 'recent30d';
  // While a subscription is off the Dock, only the scopes' own entries and admitted sessions date a level.
  // History totals rank models and record use, but cannot establish a current effort.
  const offDock = all && !completeDock;
  const latest = new Map<string, { effort: string; at: number }>();
  const see = (model: string | null, effort: string | null | undefined, timestamp: string | undefined) => {
    const at = Date.parse(timestamp ?? '');
    if (!offDock || !model || !effort || !byID.has(model)) return;
    if (at <= now && at > (latest.get(model)?.at ?? -Infinity)) latest.set(model, { effort, at });
  };
  const recorded = currentDay && data.history?.coverage === 'local-history' ? data.history.usage?.[period] : undefined;
  for (const session of [...recorded?.sessions ?? [], ...data.details?.recentSessions ?? [], ...data.details?.sessions ?? []]) {
    if (admitted(session) && !('modelApprox' in session && session.modelApprox) && Date.parse(session.lastObservedAt) >= since) {
      see(session.model, session.effort, session.lastObservedAt);
    }
  }
  const ladderFor = (model: ModelKey['model'], current: string) => publicationMatches ?
    comparisons?.ladders?.find(candidate => candidate.model === model.id && candidate.current === current && candidate.efforts.includes(current)) :
    undefined;
  const levelled = (key: ModelKey): ModelKey => {
    const current = latest.get(key.model.id)?.effort;
    if (!current) return key;
    if (!key.model.efforts.some(level => level.effort === current)) return fallbackKey(key.model);
    const ladder = ladderFor(key.model, current);
    return ladder ? { model: key.model, current, base: current, ladder } : { ...fallbackKey(key.model, true), current };
  };
  // What admitted sessions and history show, most used first. It is the whole list without a Go scope, and under All
  // with a subscription off the Dock it adds the models no visible subscription's scope lists.
  const observedKeys = () => {
    const catalog = new Map<string, ModelKey['model']>(byID);
    const observedID = (id: string | null, display?: string) => {
      if (id && catalog.has(id)) return id;
      if (id && id !== 'unknown') return;
      const unlisted = unlistedModel(display);
      if (!unlisted) return;
      catalog.set(unlisted.id, unlisted);
      return unlisted.id;
    };
    // The aggregates were counted on the engine's day; they rank the models only while that day is the one shown.
    const usage = data.history?.usage?.measure === 'total-tokens' ? recorded : undefined;
    const usages = new Map<string, { tokens: number; unboundTokens: number; position: number }>();
    const addUsage = (model: string, tokens: number, position: number) => {
      const previous = usages.get(model);
      usages.set(model, { tokens: tokens + (previous?.tokens ?? 0),
        unboundTokens: (previous?.unboundTokens ?? 0) + (position === Infinity ? tokens : 0),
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
    const totals = all ? unbound(usage) : undefined;
    if (totals) addScope(Infinity, totals);
    for (const scope of usage?.subscriptionProjects ?? []) {
      const position = positions.get(scope.subscriptionRef);
      if (position !== undefined && scope.models) addScope(position, scope.models);
    }
    const sessions = new Map<string, { model: string; at: number; tokens: number;
      rangeTokens?: number; position: number }>();
    const observations = [...usage?.sessions ?? [], ...data.details?.recentSessions ?? [], ...data.details?.sessions ?? []];
    const boundThreads = new Set(observations.filter(session => session.subscriptionRef !== null).map(thread));
    for (const session of observations) {
      if (!admitted(session)) continue;
      const position = session.subscriptionRef === null ? Infinity : positions.get(session.subscriptionRef);
      // Scoped aggregates own the ranking even when the model list is capped.
      if (position === undefined || ('modelApprox' in session && session.modelApprox)) continue;
      // An unbound history total cannot cover a new live model from a ticked tool.
      const liveOnly = position === Infinity && scopedPositions.has(position) && !('tokens' in session);
      if (scopedPositions.has(position) && !liveOnly) continue;
      const threadID = thread(session);
      const duplicateBinding = position === Infinity && boundThreads.has(threadID);
      const { lastObservedAt } = session;
      const model = observedID(session.model, session.modelDisplay);
      if (!model) continue;
      const at = Date.parse(lastObservedAt);
      if (!(at >= since && at <= now)) continue;
      // Older deliveries can name a different model in Where and in live details for the same
      // thread. Remember both published observations, while the session join below assigns tokens once.
      addUsage(model, 0, position);
      if (liveOnly) continue;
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
    return [...usages].map(([id, use]) => ({ ...fallbackKey(catalog.get(id)!), unlisted: !byID.has(id), ...use })).sort((a, b) =>
      b.tokens - a.tokens || a.position - b.position);
  };
  if (comparisons && currentDay && !visibleAll && hasSubscription) {
    const subscription = rows[0]?.account?.subscriptionRef;
    const scope = all ? 'all' : subscription && subscription === rows[0]?.id && verified.has(subscription) ? subscription : undefined;
    const scopes = comparisons[period];
    const ranked = ranking(period, scope);
    if (ranked) {
      // The engine breaks ties by its default subscription order; the saved order is known only here. Each
      // subscription's own scope says which models it used. As in the engine, a live session without recorded usage
      // never moves a measured model; only the live-only models take their place from it.
      const named = (entry: typeof ranked.models[number]) => JSON.stringify([entry.model, entry.modelDisplay]);
      const measuredPlaces = new Map<string, number>();
      const livePlaces = new Map<string, number>();
      // A capped list (otherModels) or a dropped scope (truncated) hides who else used a model. The engine ranked with
      // all of it, so its order stands then.
      const complete = !comparisons.truncated && scopes.every(own => !positions.has(own.scope) || !own.otherModels);
      for (const own of scopes) {
        const position = positions.get(own.scope);
        if (position === undefined) continue;
        for (const [places, entries] of [[measuredPlaces, own.models], [livePlaces, own.liveModels ?? []]] as const)
          for (const entry of entries) places.set(named(entry), Math.min(places.get(named(entry)) ?? Infinity, position));
      }
      const star = (key: ModelKey) => Number(key.current !== null && key.current === key.model.recommended);
      const ordered = (entries: typeof ranked.models, places: Map<string, number>) => entries.flatMap(entry => {
        const model = byID.get(entry.model) ?? (entry.model === 'unknown' ? unlistedModel(entry.modelDisplay) : undefined);
        if (!model) return [];
        const current = entry.current?.effort;
        const ladder = current && model.efforts.some(level => level.effort === current) ? ladderFor(model, current) : undefined;
        const key: ModelKey = ladder && current ? { model, current, base: current, ladder } : { ...fallbackKey(model), unlisted: !byID.has(model.id) };
        const position = complete ? places.get(named(entry)) ?? Infinity : Infinity;
        return [{ key, tokens: entry.tokens, position }];
      });
      // liveModels have no measured usage yet. They follow the ranking, so the knob has them from the first minute.
      const measured = ordered(ranked.models, measuredPlaces), live = ordered(ranked.liveModels ?? [], livePlaces);
      if (offDock) {
        for (const entry of [...ranked.models, ...ranked.liveModels ?? []])
          see(entry.model, entry.current?.effort, entry.current?.observedAt);
        const listed = new Map([...measured, ...live].map(entry => [entry.key.model.id, entry]));
        for (const key of observedKeys()) {
          const entry = listed.get(key.model.id);
          if (entry) {
            // The visible scopes already counted bound use. Only the unbound share is missing.
            entry.tokens += key.unboundTokens;
            if (entry.tokens > 0 && live.includes(entry)) {
              live.splice(live.indexOf(entry), 1);
              measured.push(entry);
            }
          } else {
            const added = { key, tokens: key.tokens, position: key.position };
            listed.set(key.model.id, added);
            (key.tokens > 0 ? measured : live).push(added);
          }
        }
        // A session a scoped history total stands for carries no tokens of its own, yet its model was used.
        for (const id of latest.keys())
          if (!listed.has(id)) live.push({ key: fallbackKey(byID.get(id)!), tokens: 0, position: Infinity });
        for (const entry of [...measured, ...live]) entry.key = levelled(entry.key);
      }
      const rankedKeys = [measured, live].flatMap(entries => entries.sort((a, b) =>
        b.tokens - a.tokens || star(b.key) - star(a.key) || a.position - b.position).map(entry => entry.key));
      const usageComplete = !ranked.otherModels && !comparisons.truncated;
      return withCatalogueModels(withLocalKeys(ranked.models.length ? rankedKeys : withUsageModels(rankedKeys)), usageComplete);
    }
  }

  const used = observedKeys(), rankedKeys = used.map(levelled);
  return withCatalogueModels(withLocalKeys(used.some(key => key.tokens > 0) ? rankedKeys : withUsageModels(rankedKeys)),
    !currentDay || !comparisons?.truncated);
}
