// SPDX-License-Identifier: MIT
import type { WireAccount, WireCockpitData, WireDisplayEventCandidate, WireQuotaDisplay, WireRow, WireWindow } from '../../generated/wire.js';
import { teMonth } from '../strings/te/quota.js';
import { cockpitMembers, isHiddenTool, memberOrder, unavailableMember } from '../members.js';
import { beforeDisplayDeadline, forecastPace, runOutMinutes, scopedWindow, withoutExpiredCredits } from '../prototype-data-adapter.js';
import { accountWorkingUntil } from '../session-activity.js';
import { cardFacts } from '../calendar-data.js';

export const PAGE_SIZE = 4;
/** How long an activity record counts as running. The age of a quota reading is Go's (quotaDisplay), never compared here. */
export const STALE_MS = 10 * 60_000;

// Only the selected verdict carries readings. Future changes supply clock markers,
// never alternative cells, account lists or expired values to the renderer.
type DisplayAccount = Pick<WireAccount, 'kind' | 'plan' | 'subscriptionRef' | 'valueState' | 'route' | 'nextChangeAt'> & {
  readonly credits?: Pick<NonNullable<WireAccount['credits']>, 'balance' | 'unit' | 'currency'> | null;
  readonly lastFailure: Pick<NonNullable<WireAccount['lastFailure']>, 'code' | 'class' | 'text' | 'nextStep' | 'action'> | null;
  readonly quotaDisplay?: readonly Pick<WireQuotaDisplay, 'from' | 'state'>[];
  readonly unavailable: boolean;
};

type DisplayTool = Pick<WireRow, 'id' | 'state' | 'name' | 'vendorKey'> & {
  readonly reason: Pick<WireRow['reason'], 'code' | 'class' | 'text'>;
  readonly nextStep: Pick<NonNullable<WireRow['nextStep']>, 'action' | 'text'> | null;
};

type DisplayWindow = Pick<WireWindow, 'id' | 'role' | 'durationSeconds' | 'label' | 'limitKey' | 'modelScope' |
  'poolKey' | 'resetMode' | 'resetsAt' | 'expiresAt' | 'displayUntil' | 'observedAt' | 'remainingPercent' | 'mcpRemaining'>;

export interface QuotaWindow {
  wire: DisplayWindow;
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

type DisplayEvent = Pick<WireDisplayEventCandidate, 'kind' | 'status' | 'priority' | 'dateOnly' | 'windowId'> & {
  readonly at: number;
  readonly expiresAt: number;
};

export interface QuotaRow {
  id: string;
  unstable: boolean;
  reserve: ReturnType<typeof cardFacts>;
  row: DisplayTool;
  account?: DisplayAccount;
  readonly toolDeadlines: readonly number[];
  /** Q2: Go's verdict for this moment. The fields below only spell it out; this page decides none of them. */
  display: Omit<WireQuotaDisplay, 'events'>;
  readonly eventCandidates?: readonly DisplayEvent[];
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

/** #2607: a subscription's monthly quota. ZCode's MCP call count is monthly too, but it is a count of its own. */
export const monthlyQuota = (window: DisplayWindow): boolean => window.role === 'monthly' && window.limitKey !== 'mcp';
const mcpCount = (window: DisplayWindow): boolean => window.role === 'monthly' && window.limitKey === 'mcp';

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

/** Engines before quotaDisplayV1 supply kept readings without a verdict. */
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

export const isShort = ({ role, durationSeconds }: DisplayWindow) => role === 'session' || role === 'daily' ||
  (role === 'other' && typeof durationSeconds === 'number' && durationSeconds <= 86_400);

/** A hard limit precedes an overage. Of two exhausted limits, the last to recover comes first. */
export function stopsFirst(a: QuotaWindow, b: QuotaWindow): number {
  const horizon = (window: QuotaWindow) => window.remaining === 0 ? 0 : window.runOut ?? Infinity;
  const back = (window: QuotaWindow) => Number.isFinite(window.reset) ? window.reset : Infinity;
  const compare = (x: number, y: number) => x === y ? 0 : x < y ? -1 : 1;
  return Number(a.full) - Number(b.full) || compare(horizon(a), horizon(b)) || compare(a.remaining!, b.remaining!) ||
    (a.remaining === 0 ? compare(back(b), back(a)) : 0);
}

/** #2607: keep the MCP count out of the Deck's plan verdict and its two overview cells. */
function planDisplay(display: WireQuotaDisplay, windows: readonly QuotaWindow[]): WireQuotaDisplay {
  const shown = windows.filter(window => window.remaining !== null);
  const count = shown.filter(window => mcpCount(window.wire));
  const plan = shown.filter(planWide).sort(stopsFirst);
  const held = shown.find(window => window.wire.id === display.cells[1]?.windowId);
  const isCount = (id?: string) => count.some(window => window.wire.id === id);
  let { cells, tightestWindowId } = display;
  if (held && (isCount(held.wire.id) || planWide(held) && held.remaining === 0)) {
    const primary = plan.find(window => !isShort(window.wire));
    // A one-time grant (#2866) lapses and limits nothing.
    const scoped = primary && shown.filter(window => scopedWindow(window.wire) && lapsesAt(window) === Infinity && !isShort(window.wire) && !window.full && window.remaining! > 0)
      .sort(stopsFirst)[0];
    const long = scoped && stopsFirst(scoped, primary) < 0 ? scoped : primary;
    if (long !== held) {
      cells = [cells[0], long ? { windowId: long.wire.id, ...(long === scoped ? { scoped: true } : {}) } : {}];
      tightestWindowId = shown.filter(window => !window.full && cells.some(cell => cell.windowId === window.wire.id)).sort(stopsFirst)[0]?.wire.id;
    }
  }
  if (!count.length) return cells === display.cells ? display : { ...display, cells, tightestWindowId };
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
export const lastReadFailed = (account: DisplayAccount | undefined): boolean => (account?.lastFailure?.code ?? 'ok') !== 'ok';

export function quotaRows(data: WireCockpitData, now: number, managedSubscriptions = false): QuotaRow[] {
  // D943: once a kept reading runs out after a failed read there is no number to show, so the place goes with it.
  const rows = cockpitMembers(data).map(({ key, row, account, unstable }) => quotaRow(data, key, row, account, now, unstable))
    .filter(({ row, account, display }) => !(display.state === 'none' && account?.quotaDisplay?.length &&
      (lastReadFailed(account) || ['failed', 'needs_action', 'needs_keychain'].includes(row.state))));
  // The host's widget catalogue is the membership boundary. Pending tools belong in Subscriptions.
  if (managedSubscriptions) return rows.filter(({ row, account, consent, failed }) => {
    if (account?.unavailable) return true;
    if (consent || row.state === 'unsupported') return false;
    const hasReading = account?.valueState === 'current' || account?.valueState === 'retained';
    if (row.state === 'off') return row.reason.code === 'ok' && hasReading;
    return !failed || hasReading;
  });
  const consentRows = data.projection.rows.filter(row => !isHiddenTool(row.id) && quotaDisplay(row, undefined, now).state === 'consent' && !rows.some(member => member.row.id === row.id));
  const order = memberOrder();
  const positions = new Map(data.projection.rows.map((row, index) => [row.id, index]));
  const rank = (row: QuotaRow) => {
    const index = order.indexOf(row.id);
    return index < 0 ? order.length + (positions.get(row.row.id) ?? 0) : index;
  };
  return [...rows, ...consentRows.map(row => quotaRow(data, 'consent:' + row.id, row, undefined, now))]
    .sort((a, b) => rank(a) - rank(b));
}

function displayAccount(account: WireAccount): DisplayAccount {
  const { kind, plan, subscriptionRef, valueState, route, nextChangeAt, credits, lastFailure, quotaDisplay } = account;
  return {
    kind, plan, subscriptionRef, valueState, route, nextChangeAt, unavailable: unavailableMember(account),
    credits: credits && { balance: credits.balance, unit: credits.unit, currency: credits.currency },
    lastFailure: lastFailure && { code: lastFailure.code, class: lastFailure.class, action: lastFailure.action, text: lastFailure.text, nextStep: lastFailure.nextStep },
    quotaDisplay: quotaDisplay?.map(({ from, state }) => ({ from, state })),
  };
}

function displayWindow(window: WireWindow, shown: boolean): DisplayWindow {
  const { id, label, role, durationSeconds, limitKey, modelScope, poolKey, resetMode, resetsAt, expiresAt,
    displayUntil, observedAt, remainingPercent, mcpRemaining } = window;
  return { id, label, role, durationSeconds, limitKey, modelScope, poolKey, resetMode, resetsAt, expiresAt,
    displayUntil, observedAt, remainingPercent: shown ? remainingPercent : null, mcpRemaining: shown ? mcpRemaining : null };
}

function quotaRow(data: WireCockpitData, id: string, row: WireRow, account: WireAccount | undefined, now: number, unstable = false): QuotaRow {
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
    const projected = displayWindow(wire, !!shown);
    return { wire: projected, remaining: projected.remainingPercent, stale: kept, reset: time(wire.resetsAt), runOut,
      forecastAt: unknownReset ? forecastAt : runOut, full: !!shown && wire.full === true,
      pace: stale || kept || !shown ? null : forecastPace(data, row.id, account, wire, now) };
  });
  const { events, ...withoutEvents } = verdict;
  const display = planDisplay(events ? withoutEvents : verdict, windows);
  // A date starts at local midnight and remains live until its projected expiry.
  const eventCandidates = events?.filter(event => time(event.expiresAt) > now && (time(event.at) > now || (event.dateOnly && event.kind === 'announced')))
    .map(({ kind, status, priority, dateOnly, windowId, at, expiresAt }) =>
      ({ kind, status, priority, dateOnly, windowId, at: time(at), expiresAt: time(expiresAt) }));
  const workingUntil = !account || consent || stale || display.state === 'none' ? null : accountWorkingUntil({
    ...account,
    activity: account.activity?.filter(activity => {
      const record = time(activity.subagentAt ?? activity.recordAt);
      return record <= now && now < record + STALE_MS;
    }),
  }, now, row);
  const signalDeadline = Math.max(...(account?.activity ?? []).filter(activity => activity.bindingVerified &&
    activity.subscriptionRef === account?.subscriptionRef && time(activity.subagentAt ?? activity.recordAt) <= now)
    .map(activity => time(activity.subagentAt ?? activity.recordAt) + STALE_MS));
  const admitted = consent || !account ? undefined : withoutExpiredCredits(account, now);
  const reserve = admitted && data.details?.subscriptions?.length ? cardFacts(data, { key: id, row, account: admitted, unstable: false }, now) : null;
  const tool = { id: row.id, name: row.name, state: row.state, vendorKey: row.vendorKey,
    reason: { code: row.reason.code, class: row.reason.class, text: row.reason.text },
    nextStep: row.nextStep && { action: row.nextStep.action, text: row.nextStep.text } };
  const toolDeadlines = admitted ? [] : (row.quotaDisplay ?? []).map(entry => time(entry.from));
  return { id, row: tool, unstable, reserve, account: admitted && displayAccount(admitted), toolDeadlines,
    walletUntil: time(account?.credits?.displayUntil),
    workingUntil: workingUntil === null ? null : Math.min(workingUntil, signalDeadline),
    display, eventCandidates, consent, failed, stale, observed, windows };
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
  row.display.state !== 'none' && !row.consent && !row.failed && !row.stale && row.account?.valueState === 'current';

export function quotaDeadline(rows: QuotaRow[], now: number): number | null {
  const next = Math.min(...rows.flatMap(row => [row.workingUntil ?? NaN, time(row.account?.nextChangeAt), row.walletUntil,
    ...(row.account?.quotaDisplay?.map(entry => time(entry.from)) ?? row.toolDeadlines ?? []),
    ...(row.eventCandidates ?? []).map(event => event.expiresAt),
    ...row.windows.flatMap(window => [window.reset, window.runOut ?? NaN, time(window.wire.displayUntil)])])
    .filter(value => value > now));
  return Number.isFinite(next) ? next : null;
}

/** The named plan columns use the plan's own reading when Go's cell highlights a narrower scope. */
export function planSlot(row: QuotaRow, window: QuotaWindow | undefined, index: number) {
  if (!window || planWide(window)) return window;
  const own = row.windows.filter(candidate => planWide(candidate) && candidate.remaining !== null);
  return own.find(candidate => candidate.wire.role === (index === 0 ? 'session' : 'weekly')) ??
    (index === 1 ? own.find(candidate => monthlyQuota(candidate.wire)) : undefined) ??
    own.filter(candidate => isShort(candidate.wire) === (index === 0)).sort(stopsFirst)[0] ?? window;
}

export const columnCells = (row: QuotaRow) => quotaCells(row).fields.map((window, index) => planSlot(row, window, index));

export function projectQuota(data: WireCockpitData, now: number, managed: boolean, scope: string) {
  const rows = quotaRows(data, now, managed);
  const selected = rows.find(row => row.id === scope);
  return { rows, selected, nextDeadline: quotaDeadline(rows, now) } as const;
}

export type QuotaPageModel = ReturnType<typeof projectQuota>;

export function quotaPage(rows: readonly QuotaRow[], selected: QuotaRow | undefined, requested: number, pending?: number) {
  const last = Math.max(0, Math.ceil((pending ?? rows.length) / PAGE_SIZE) - 1);
  const page = selected && pending === undefined ? Math.floor(rows.indexOf(selected) / PAGE_SIZE) : Math.min(last, requested);
  return { page, maxPage: last, visible: rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) };
}
