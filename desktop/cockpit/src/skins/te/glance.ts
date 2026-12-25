// SPDX-License-Identifier: MIT
import { nameHTML } from './label.js';
import { effectiveAt } from '../../calendar-data.js';
import { dayOffset } from '../../calendar-time.js';
import { moneyText } from '../../prototype-data-adapter.js';
import { withoutConfirmedAnnouncements } from '../../reset-events.js';
import type { WireResetEvent } from '../../../generated/wire.js';
import { teBackIn, teGlanceConclusion, teGlanceWords, teLongColumn, teMonth, teShortWindow, teQuotaWords, teResetText, teTapeWeekdayWidth, teTapeWords, teWindowPeriod, teWindowWord, teWithoutHours } from '../../strings/te/quota.js';
import { icon, writeKey } from './controls.js';
import { consentLocationsHTML } from './overlays/consent.js';
import { bar, keptAfterFailure, nothingReadable, observe, percent, readAt, rowBrand } from './page.js';
import { quotaPace, value } from './pages/quota.js';
import { columnRead, hasRetainedQuota, headlineOf, isShort, lapsesAt, longColumn, monthlyOnly, monthlyQuota, PAGE_SIZE, planWide, quotaCells, readingCurrent, returnsWithinQuota, stopsFirst } from './quota.js';
import type { QuotaRow, QuotaWindow } from './quota.js';
import type { TE } from './state.js';
import { escapeHTML as html, HOUR, nextUnblockedReset, tapeEventTime, tapeHTML, tapeSpan } from './tape.js';

export function paintExpand(c: TE) {
  const expand = c.get('te-expand');
  // D908: the same word in both states; only the mark and the spoken action say that the Deck already exists.
  writeKey(expand, icon(c.offersDeck ? 7 : 8) + c.text('expand'));
  expand.setAttribute('aria-label', c.text(c.offersDeck ? 'toDeckLabel' : 'expandLabel'));
}

const MAX_ROWS = 8;
/** #2607: no page turning. Up to eight subscriptions have a row; with more the first seven, and one line names the others. */
export const glanceVisible = (rows: readonly QuotaRow[]) => rows.slice(0, rows.length > MAX_ROWS ? MAX_ROWS - 1 : MAX_ROWS);

/** With one subscription the Glance shows its windows, the first rows of its own Deck page. #2592: not after a failed
 * read. The window rows have no place to say so; the subscription's one row does. */
export const glanceSingle = (rows: readonly QuotaRow[]) =>
  rows.length === 1 && !rows[0]!.consent && !rows[0]!.failed && !keptAfterFailure(rows[0]!) &&
    rows[0]!.windows.some(window => window.remaining !== null) ? rows[0] : undefined;

/** Two subscriptions of one tool are told apart by their plan. */
function twinPlan(c: TE, row: QuotaRow) {
  return row.account?.plan.name && c.rows.filter(other => other.row.id === row.row.id).length > 1 ? c.local(row.account.plan.name) : '';
}
const memberName = (c: TE, row: QuotaRow) => [c.local(row.row.name), twinPlan(c, row)].filter(Boolean).join(' ');
const chevron = '<i class="te-glance-chevron" aria-hidden="true"></i>';

/** The white number of a row: what stops the subscription first, else the first one that is shown. */
const mainCell = (row: QuotaRow) => {
  const { fields, tightest } = quotaCells(row);
  return tightest ?? fields.find(window => window && window.remaining !== null);
};

/** What the two column titles name: the plan's 5 hours, and its week or month. */
const titled = [
  (window: QuotaWindow) => planWide(window) && (window.wire.durationSeconds ?? (window.wire.role === 'session' ? 18_000 : 0)) === 18_000,
  (window: QuotaWindow) => planWide(window) && (window.wire.role === 'weekly' || monthlyQuota(window.wire)),
];

/** #2733: from five rows a cell has no line for a window's name, so it holds the window its column title names. Only a
 *  subscription without one keeps another there (`named` false). `tighter` are the windows left out that stop first: a
 *  model's or pool's, or one of the subscription's own, such as a daily one. */
function denseCells(row: QuotaRow) {
  const { fields, tightest } = quotaCells(row);
  const cells = titled.map((titles, index) => {
    const own = fields[index];
    const window = own && own.remaining !== null && titles(own) ? own :
      row.windows.filter(other => other.remaining !== null && titles(other)).sort(stopsFirst)[0] ?? own;
    // The engine's own choice may be a model's window while the plan's daily one stops first too: both are said.
    const daily = row.windows.filter(other => planWide(other) && !titles(other) && other.remaining !== null &&
      lapsesAt(other) === Infinity && isShort(other.wire) === (index === 0)).sort(stopsFirst)[0];
    const tighter = [...new Set([own, daily])].flatMap(left =>
      left && window && left !== window && left.remaining !== null && stopsFirst(left, window) < 0 ? [left] : []);
    return { window, named: !!window && titles(window), tighter };
  });
  const shown = cells.flatMap(({ window }) => window && window.remaining !== null ? [window] : []);
  const main = !tightest || shown.includes(tightest) ? tightest ?? shown[0] : [...shown].sort(stopsFirst)[0];
  return { cells, main };
}

/** The windows the rows of this Glance show, which its column titles are read from. */
export const glanceCells = (c: TE) => (row: QuotaRow) =>
  c.rows.length > PAGE_SIZE ? denseCells(row).cells.map(cell => cell.window) : quotaCells(row).fields;

/** The word in the slot of "mo" for a window its column title does not name. */
function periodWord(c: TE, { wire }: QuotaWindow) {
  const locale = c.appearance.locale, words = teGlanceWords[locale];
  if (wire.role === 'monthly') return teLongColumn[locale].prefix;
  if (wire.role === 'weekly') return words.week;
  if (wire.role === 'daily' || wire.durationSeconds === 86_400) return words.day;
  return teShortWindow(locale, wire.durationSeconds ?? (wire.role === 'session' ? 18_000 : null)) ?? words.other;
}

/** Five and more: number, bar, and the time the white quota is back at the bar's end. */
function denseCell(c: TE, row: QuotaRow, cell: ReturnType<typeof denseCells>['cells'][number], main: boolean,
  column: 'short' | 'long', now: number, columnPrefix: string) {
  const { window, named, tighter } = cell;
  if (!window || window.remaining === null) return '';
  const locale = c.appearance.locale, words = teGlanceWords[locale];
  const prefix = named ? columnPrefix : periodWord(c, window);
  // The full name of a window the title does not name, and of each tighter one the cell leaves out.
  const note = [named ? '' : c.local(window.wire.label), ...tighter.map(left => words.tighterHidden(c.local(left.wire.label)))].filter(Boolean).join(' · ');
  const stale = row.stale || window.stale, kept = window.stale && !row.stale;
  const until = window.reset - now, depleted = window.remaining === 0 && !window.full && !c.showUsed;
  const amount = c.showUsed ? 100 - window.remaining : window.remaining;
  const seconds = window.wire.durationSeconds;
  const needle = until > 0 && seconds && !kept ? Math.round(percent(until / (seconds * 10)) / 100 * 11) : undefined;
  const lead = window.full && window.remaining === 0 ? [words.payg, named ? '' : prefix].filter(Boolean).join(' ') : prefix;
  // A passed reset is not a time to wait for; an unknown one is said.
  const known = Number.isFinite(window.reset) && until <= 0 ? undefined : teBackIn(locale, until, column === 'long');
  const [whole, brief] = known ?? ['', ''];
  // A quota now billed says so with its return time, main number or not.
  const billed = window.full && window.remaining === 0;
  // The word for a window the title does not name stays, white number or not. Where that word is itself a length of
  // time ("3d"), the bare wait never follows it ("3d 3d"): without room for both, the wait stands alone.
  const forms = !(main || billed) || kept || !known ? (named ? [] : [prefix]) : !named && /^\d/.test(prefix) ?
    [[lead, whole].filter(Boolean).join(' · '), ...billed ? [[words.payg, whole].join(' · '), [words.payg, brief].join(' '), words.payg] : [whole]] :
    [[lead, whole].filter(Boolean).join(' · '), [lead, brief].filter(Boolean).join(' '), lead, ...(named || lead === prefix ? [] : [prefix])];
  const back = depleted ? '' : forms[0] ? `<small data-role="glance-back" data-forms="${html(JSON.stringify(forms))}">${html(forms[0])}</small>` : '';
  const used = Number.isFinite(window.reset) && until > 0 ? teGlanceUsed(c, prefix, until) : [prefix, known?.[0] ?? c.text('used')].filter(Boolean).join(' · ');
  // Too long for the column, a month used up keeps its days and drops the hours.
  const usedForms = JSON.stringify([used, teWithoutHours(used)]);
  const number = depleted ? `<b class="te-glance-used" data-role="glance-back" data-forms="${html(usedForms)}" title="${html([c.text('used'), note].filter(Boolean).join(' · '))}">${html(used)}</b>` :
    `<b><span data-role="reading-number">${Math.round(amount)}<sup>%</sup></span></b>`;
  return `<span class="te-value te-glance-dense${main && !stale ? '' : ' te-secondary'}" data-role="quota-value" data-column="${column}" data-reading="${html(row.id + ':' + window.wire.id)}"${note ? ` title="${html(note)}"` : ''}
    ${!stale && !row.failed && !depleted ? `data-reading-value="${Math.round(amount)}" data-reading-unit="%"` : ''} data-remaining="${window.remaining}" data-reset="${window.reset}" data-reading-owner="${html(row.id)}">
    <span class="te-reading-clip">${number}${window.runOut ? '<i class="te-badge te-warning">!</i>' : ''}${back}</span>${bar(amount, 12, needle)}${note ? `<span class="te-glance-spoken">${html(note)}</span>` : ''}</span>`;
}
const teGlanceUsed = (c: TE, prefix: string, until: number) =>
  [prefix, teResetText(c.appearance.locale, c.since(until / 60_000), false).replace(/^In /, 'in ')].filter(Boolean).join(' · ');

/** From five rows the status has no line of its own. Behind the name stand the plan that tells twins apart and, for a
 *  kept figure, the bare time or date it was read; the whole sentence is its tooltip and what a screen reader hears. */
function denseTagHTML(c: TE, row: QuotaRow, now: number) {
  if (row.consent) return '';
  const twin = twinPlan(c, row), plan = twin ? nameHTML(twin, 'small') : '';
  // #2708: an expired row says its words behind its name. Only beside grey numbers that leave them no room does
  // fitGlance fall back to the bare time or date; a screen reader hears the words either way.
  const expired = expiredStatus(c, row, now);
  if (expired) {
    const forms = Number.isFinite(row.observed) ? [expired, readAt(c, row.observed, now)] : [expired];
    return `${plan}<small class="te-glance-read te-glance-expired" data-expired-forms="${html(JSON.stringify(forms))}" title="${
      html([twin, expired].filter(Boolean).join(' · '))}" aria-hidden="true">${html(expired)}</small><span class="te-glance-spoken">${html(expired)}</span>`;
  }
  const kept = row.stale ? [] : denseCells(row).cells.flatMap(({ window }) => window?.stale && window.remaining !== null ? [window] : []);
  const at = row.stale ? row.observed : Math.min(...kept.map(window => Date.parse(window.wire.observedAt ?? '') || row.observed));
  // Never read: the cells say "? Can't read". A wallet row has no such cell, so the words stay here.
  if (!Number.isFinite(at)) return plan || (row.failed && row.account?.kind === 'api' ? nameHTML(observe(c, row, now), 'small') : '');
  const read = readAt(c, at, now), date = new Date(at);
  const bare = read === c.text('yesterday') ? (date.getMonth() + 1) + '/' + date.getDate() : read;
  const sentence = row.stale ? observe(c, row, now) :
    [kept.map(window => c.local(window.wire.label)).join(c.text('listSeparator')), teTapeWords[c.appearance.locale].tapeNoReading, read].join(' · ');
  return `${plan}<small class="te-glance-read" title="${html([twin, sentence].filter(Boolean).join(' · '))}" aria-hidden="true">${html(bare)}</small><span class="te-glance-spoken">${html(sentence)}</span>`;
}

/** One subscription, on the Deck's rows and columns with the right side covered. */
export function glanceRowHTML(c: TE, row: QuotaRow, status: string, now: number, cellLabel: (window: QuotaWindow | undefined, index: number) => boolean | string) {
  const dense = c.rows.length > PAGE_SIZE;
  const name = c.local(row.row.name);
  const title = `<strong>${rowBrand(c, row)}${nameHTML(name, 'span', 'te-reading-name')}${dense ? denseTagHTML(c, row, now) : ''}${chevron}</strong>` +
    (dense ? '' : nameHTML(status, 'small', 'te-glance-plan'));
  const shell = (attributes: string, cells: string) => `<div class="te-glance-row${row.stale ? ' stale' : ''}" role="row"><div role="cell">
    <button type="button" class="te-glance-row-target" ${attributes}>${row.workingUntil ? '<i class="te-glance-run-dot" aria-hidden="true"></i>' : ''}${title}${cells}</button></div></div>`;
  if (row.consent) return shell(`data-act="consent-review:${html(row.row.id)}"`,
    `<span class="te-glance-state">${html(teGlanceWords[c.appearance.locale][dense ? 'waiting' : 'unread'])}${dense ? '' : `<small>${consentLocationsHTML(c, row.row.id)}</small>`}</span>`);
  const open = `data-role="glance-row-open" data-act="glance-open" data-member="${html(row.id)}"`;
  if (row.account?.kind === 'api') {
    // F05: no spend history exists for pay-as-you-go accounts, so the row shows the wallet and never a spend.
    const wallet = moneyText(row.account.credits ?? null, c.appearance.locale);
    const label = html(c.text('walletBalance'));
    // From five rows the label has no line under the amount; this row has no 5-hour reading, so it takes that column.
    // Too long for the column, the amount drops its cents, then is written compact; it is never cut.
    const forms = !dense || wallet === null ? '' : ` title="${html(wallet)}" data-forms="${html(JSON.stringify([wallet,
      ...(['whole', 'compact'] as const).map(short => moneyText(row.account!.credits ?? null, c.appearance.locale, short))]))}"`;
    return shell(open, wallet === null ? '' : `${dense ? `<span class="te-glance-wallet-label" data-column="short">${label}</span>` : ''}<span class="te-value te-glance-wallet" data-column="long"><span class="te-reading-clip"><b${forms}>${
      html(wallet)}</b></span>${dense ? '' : `<small>${label}</small>`}</span>`);
  }
  const picked = dense ? denseCells(row) : undefined;
  const fields = picked?.cells.map(cell => cell.window) ?? quotaCells(row).fields, main = picked ? picked.main : mainCell(row);
  if (!fields.some(window => window && window.remaining !== null)) return shell(open, row.failed ?
    `<span class="te-glance-state"><i class="te-badge" aria-hidden="true">?</i> ${html(c.text('cannotRead'))}</span>` : '');
  return shell(open, fields.map((window, index) => {
    const column = index === 0 ? 'short' : 'long', label = cellLabel(window, index);
    if (picked) return denseCell(c, row, picked.cells[index]!, !!window && window === main, column, now, typeof label === 'string' ? label : '');
    return window && window.remaining !== null ? `<span class="te-glance-cell" data-column="${column}">${value(c, window, row, now, label, window === main, '', true)}</span>` : '';
  }).join(''));
}

/** The plan's own window of its period, not a further limit that runs over the same period (#2988). */
const ownWindow = (window: QuotaWindow, key: 'weekly' | 'five_hour') => planWide(window) && ['main', key].includes(window.wire.limitKey);
const ownWeek = (window: QuotaWindow) => window.wire.role === 'weekly' && ownWindow(window, 'weekly');

/** The column titles' words for the plan's own windows; any other keeps its name. */
function windowName(c: TE, window: QuotaWindow) {
  if (ownWeek(window)) return teLongColumn[c.appearance.locale].week;
  return window.wire.durationSeconds === 18_000 && ownWindow(window, 'five_hour') ? teShortWindow(c.appearance.locale, 18_000)! : c.local(window.wire.label);
}

/** Its windows in the Deck's order: week, 5 hours, then the tightest of the others. The rest stay on its Deck page. */
function singleWindows(row: QuotaRow) {
  const rank = (window: QuotaWindow) => !planWide(window) ? 3 : window.wire.role === 'weekly' ? 0 : window.wire.durationSeconds === 18_000 ? 1 : 2;
  return row.windows.filter(window => window.remaining !== null).sort((a, b) => rank(a) - rank(b) || a.remaining! - b.remaining!).slice(0, PAGE_SIZE);
}

export function glanceSingleHTML(c: TE, row: QuotaRow, now: number) {
  const main = mainCell(row);
  return singleWindows(row).map(window =>
    `<div class="te-glance-row${row.stale ? ' stale' : ''}" role="row"><div role="cell"><button type="button" class="te-glance-row-target" data-role="glance-row-open" data-act="glance-open" data-member="${html(row.id)}" data-window="${html(window.wire.id)}">
      <span class="te-glance-owner">${html(c.local(row.row.name))}</span><strong>${nameHTML(windowName(c, window), 'span', 'te-reading-name')}${chevron}</strong>
      <small class="te-glance-plan">${html(teWindowPeriod(c.appearance.locale, window.wire.durationSeconds))}</small>
      <span class="te-glance-cell" data-column="short">${value(c, window, row, now, false, window === main, '', true)}</span>
      <small class="te-glance-pace">${html(quotaPace(c, window, row, now, false))}</small></button></div></div>`).join('');
}

/** #2607: the last line names the subscriptions it stands for, used up first, then running out, and opens the Deck. */
export function glanceRestHTML(c: TE) {
  const rest = c.rows.slice(glanceVisible(c.rows).length);
  if (!rest.length) return '';
  const words = teGlanceWords[c.appearance.locale];
  const rank = (row: QuotaRow) => row.consent || row.failed || row.stale ? 2 : row.display.state === 'used_up' ? 0 : row.display.state === 'runs_out' ? 1 : 2;
  const names = [...rest].sort((a, b) => rank(a) - rank(b)).map(row =>
    memberName(c, row) + (row.failed ? ' ?' : ['\u00a0' + words.used, '\u00a0!', ''][rank(row)])).join(words.separator);
  return `<div class="te-glance-row te-glance-rest" role="row"><div role="cell"><button type="button" class="te-glance-row-target" data-role="glance-rest" data-act="expand" title="${html(names)}"
    aria-label="${html(words.moreLabel(rest.length) + ' · ' + names)}"><span class="te-glance-names"><span>${html(words.more(rest.length))}</span>${chevron}<small>${html(names)}</small></span></button></div></div>`;
}

export function glanceLabels(c: TE, rows: readonly QuotaRow[]) {
  const cells = glanceCells(c);
  return `<div class="te-column-labels te-glance-labels">${columnRead(rows, 0, cells) ? `<small data-column="short">${teShortWindow(c.appearance.locale, 18_000)!}</small>` : ''}${
    columnRead(rows, 1, cells) ? `<small data-column="long">${teLongColumn[c.appearance.locale][longColumn(rows, cells)]}</small>` : ''}</div>`;
}

type EventKind = 'restore' | 'overage' | 'forecast' | 'reset' | 'announced' | 'confirmed';
export type QuotaEvent = { row: QuotaRow; at: number; kind: EventKind; window?: QuotaWindow; dateOnly?: boolean };

const eventPriority = ({ kind }: QuotaEvent) => kind === 'announced' ? 2 : kind === 'forecast' ? 1 : 0;

export function firstQuotaEvent(ordered: readonly QuotaEvent[]) {
  const first = ordered[0];
  if (!first) return undefined;
  return ordered.find(event => event.at - first.at <= HOUR / 4 && eventPriority(event) === 0) ??
    ordered.find(event => event.at - first.at <= HOUR / 4 && eventPriority(event) === 1) ?? first;
}

export const tapeEventMark = (kind: EventKind) => kind === 'forecast' ? '····' : kind === 'announced' ? '◇' : kind === 'confirmed' ? '◆' : '│';
export const isTapeEstimate = (event: QuotaEvent) => eventPriority(event) !== 0;

function appliesReset(event: WireResetEvent, row: QuotaRow, now: number) {
  return event.kind !== 'reset_credit' && event.rowId === row.row.id && Date.parse(event.expiresAt) > now &&
    !!row.account && (!event.planIds?.length || event.planIds.includes(row.account.plan.id));
}

export function glanceResetDeadline(c: TE) {
  const now = c.model?.now;
  if (now === undefined) return Infinity;
  const times = withoutConfirmedAnnouncements(c.model?.data.details?.resetEvents ?? []).flatMap(event => {
    if (!c.rows.some(row => readingCurrent(row) && appliesReset(event, row, now))) return [];
    const at = effectiveAt(event.schedule);
    return at === null ? [] : [at, Date.parse(event.expiresAt)].filter(time => time > now);
  });
  return Math.min(...times, Infinity);
}

/** D887: seven days, whatever the Deck shows; 30 when there are only monthly quotas (#2607). */
const glanceRange = (rows: readonly QuotaRow[]) => rows.length > 0 && rows.every(monthlyOnly) ? '30d' : '7d';

export function quotaEvents(c: TE, scope: readonly QuotaRow[], now: number) {
  const end = now + tapeSpan('30d');
  const events: QuotaEvent[] = [];
  const add = (row: QuotaRow, at: number, kind: EventKind, window?: QuotaWindow, dateOnly?: boolean) => {
    if (at > now && at <= end) events.push({ row, at, kind, window, dateOnly });
  };
  const resetEvents = withoutConfirmedAnnouncements(c.model?.data.details?.resetEvents ?? []);
  // Every trusted run-out, also one past the thirty days the events stop at (a month can have 31).
  const runOuts: QuotaEvent[] = [];
  let allBlocked = scope.length > 0;
  for (const row of scope) {
    const windows = row.windows.filter(window => planWide(window) && window.remaining !== null && !window.stale);
    if (!readingCurrent(row) || !row.account) { allBlocked = false; continue; }
    if (row.account.kind === 'api') {
      allBlocked &&= row.account.credits?.balance === 0;
      continue;
    }
    const blocked = windows.filter(window => !window.full && window.remaining === 0);
    allBlocked &&= blocked.length > 0;
    if (blocked.length && blocked.every(window => window.reset > now)) {
      const restoreAt = nextUnblockedReset(windows, now);
      if (restoreAt !== undefined) add(row, restoreAt, 'restore');
    }
    const returns = returnsWithinQuota(row, now);
    for (const window of windows) {
      if (!blocked.length && window.runOut !== null) {
        add(row, window.runOut, 'forecast', window);
        if (window.runOut > now) runOuts.push({ row, at: window.runOut, kind: 'forecast', window });
      }
      const overage = window.remaining === 0 && window.reset === returns;
      const long = (window.wire.durationSeconds ?? 0) >= 24 * HOUR / 1000;
      if (c.glance || overage || long || window.runOut !== null) {
        if (blocked.includes(window) && events.some(event => event.row === row && event.at === window.reset && event.kind === 'restore')) continue;
        add(row, window.reset, overage ? 'overage' : 'reset', window);
      }
    }
    for (const event of resetEvents) {
      if (!appliesReset(event, row, now)) continue;
      const at = effectiveAt(event.schedule);
      if (at !== null) add(row, at, event.status === 'confirmed' ? 'confirmed' : 'announced', undefined, event.schedule?.precision === 'date');
    }
  }
  return { ordered: events.sort((a, b) => a.at - b.at), allBlocked, runOuts: runOuts.sort((a, b) => a.at - b.at) };
}

/** #2708: the listed subscriptions whose reading the engine withdrew for its age. */
export const expiredRows = (rows: readonly QuotaRow[]) =>
  rows.filter(row => !row.consent && row.display.availabilityNotice?.showWithAvailable);

/** #2708: the expiry notice's sentence with the old subscriptions named. */
export const expiredHeading = (c: TE, old: readonly QuotaRow[]) => teGlanceConclusion[c.appearance.locale]
  .expired(old.map(row => memberName(c, row)).join(c.text('listSeparator')), old.length);

/** #2708: what an expired row of an All list says where its plan stood, so that it reads as old whatever leads the line:
 *  when it was last read, else that it is out of date. Empty for any other row. */
export function expiredStatus(c: TE, row: QuotaRow, now: number): string {
  if (!expiredRows([row]).length) return '';
  const words = teGlanceWords[c.appearance.locale];
  return Number.isFinite(row.observed) ? words.lastRead(readAt(c, row.observed, now)) : words.outOfDate;
}

/** #2708: what still goes ahead of the expiry notice on the Deck: a run-out or a return in the engine's seven days. */
export const expiryLead = (ordered: readonly QuotaEvent[], now: number) => firstQuotaEvent(ordered.filter(event =>
  (event.kind === 'forecast' || event.kind === 'restore' || event.kind === 'overage') && event.at <= now + tapeSpan('7d')));

type Conclusion = { event?: QuotaEvent; text: string };
const onPace = (window: QuotaWindow) => window.remaining! > 0 && ['on_track', 'surplus', 'full'].includes(window.pace ?? '');
/** Every quota of the plan is judged by the engine to last to its reset. No judgement is no evidence. */
const lasts = (row: QuotaRow) => {
  const plan = row.windows.filter(window => planWide(window) && window.remaining !== null);
  return readingCurrent(row) && plan.length > 0 && plan.every(onPace);
};
/** With one subscription its MCP count and model quotas are listed beside the plan's, which the sentence does not judge.
 *  These are the listed ones that are not on pace themselves: the sentence and the strip must not speak for them. */
function unproven(c: TE, row: QuotaRow | undefined, now: number): QuotaWindow[] {
  if (!row) return [];
  const listed = new Set([...singleWindows(row), ...row.windows.slice(0, 3)]);
  return [...listed].filter(window => !planWide(window) && window.remaining !== null &&
    (window.stale || !onPace(window) || quotaPace(c, window, row, now) === teQuotaWords[c.appearance.locale].fasterPace));
}

/** The judged quotas by name, shortest first. */
function judgedNames(c: TE, row: QuotaRow) {
  const words = teGlanceWords[c.appearance.locale];
  return row.windows.filter(window => planWide(window) && window.remaining !== null)
    .sort((a, b) => (a.wire.durationSeconds ?? Infinity) - (b.wire.durationSeconds ?? Infinity))
    .map(window => ownWeek(window) ? words.week : monthlyQuota(window.wire) && window.wire.label.en === teMonth.en ? words.month : windowName(c, window));
}

const newsRank = (event: QuotaEvent) => event.kind === 'forecast' ? 0 : event.kind === 'restore' || event.kind === 'overage' ? 1 : event.kind === 'reset' ? 3 : 2;

function conclusion(c: TE, scope: readonly QuotaRow[], { ordered: events, allBlocked, runOuts }: ReturnType<typeof quotaEvents>, now: number,
  left: readonly QuotaWindow[]): Conclusion & { named?: boolean } {
  const locale = c.appearance.locale, words = teGlanceConclusion[locale], own = teGlanceWords[locale];
  // #2592: a kept reading after a failed read is no calm state either.
  if (nothingReadable(scope)) return { text: html(teQuotaWords[locale].unreadNow) };
  // F1: the reference's words, which fit the line.
  if (scope.length && scope.every(row => row.failed)) return { text: html(hasRetainedQuota(scope) ? own.nothingNow : c.text('cannotRead')) };
  if (allBlocked) {
    // The events stop at 30 days; a month can come back later than that, and its time is still known.
    const restore = events.find(event => event.kind === 'restore') ?? scope.flatMap(row => {
      const windows = row.windows.filter(window => planWide(window) && window.remaining !== null && !window.stale);
      const at = windows.every(window => window.full || window.remaining !== 0 || window.reset > now) ? nextUnblockedReset(windows, now) : undefined;
      return at === undefined ? [] : [{ row, at }];
    }).sort((a, b) => a.at - b.at)[0];
    if (!restore) return { text: html(words.unavailable) };
    const name = memberName(c, restore.row);
    const written = (dateOnly: boolean) => tapeEventTime(locale, restore.at, now, false, dateOnly, teTapeWeekdayWidth[locale]).text;
    // Beyond a week the time is a date, which can stand without its clock.
    const forms = words.earliest(written(false), Math.abs(dayOffset(now, restore.at)) > 6 ? written(true) : undefined);
    const [head, tail] = forms[0]!;
    return { text: `<span class="te-name te-glance-earliest" data-forms-around="${html(JSON.stringify(forms))}" title="${html(head + name + tail)}"><span>${
      html(head)}</span><span class="te-glance-earliest-name">${html(name)}</span><span>${html(tail)}</span></span>` };
  }
  // #2067: a run-out before its reset, then what comes back, then a published reset. A quota that is not used up and
  // simply resets is no news. The range limits what the strip draws and what comes after a run-out, never the run-out.
  const range = glanceRange(scope), upcoming = events.filter(item => newsRank(item) < 3 && item.at <= now + tapeSpan(range));
  // #2708: the expiry notice gives way to a run-out and to a return in the engine's seven days, and goes ahead of the rest.
  const old = expiredRows(scope);
  const event = runOuts[0] ?? (old.length ? upcoming.find(item => newsRank(item) === 1 && item.at <= now + tapeSpan('7d')) :
    upcoming.find(item => newsRank(item) === 1) ?? firstQuotaEvent(upcoming));
  if (event) return { event, text: '' };
  if (old.length) {
    const heading = expiredHeading(c, old);
    // Names too long for the Glance line fall back to the engine's unnamed heading (fitGlance). The span clips nothing
    // of its own: the line can tell that it overflows, and no descender is cut.
    return { text: `<span data-compact="${html(c.local(old[0]!.display.availabilityNotice!.heading))}" title="${html(heading)}">${html(heading)}</span>` };
  }
  // #3206: with no plan window to judge, the engine's headline names one quota.
  const headline = headlineOf(scope);
  if (headline) return { text: html(c.local(headline.text)) };
  if (scope.length && scope.every(lasts)) {
    const sentence = left.length ? own.lastsNamed(judgedNames(c, scope[0]!)) : scope.length === 1 ? own.lastsOne : own.lastsAll;
    return { named: left.length > 0, text: `<span>${html(sentence)}</span><small data-role="glance-basis">${html(own.pace)}</small>` };
  }
  // "No known changes" only when the page shows none: not without a current reading, and not over a reset it names.
  if (scope.length && !scope.some(readingCurrent)) return { text: html(own.noCurrent) };
  const end = now + tapeSpan(range);
  const resets = scope.some(row => row.windows.some(window => window.remaining !== null && window.reset > now && window.reset <= end));
  return { text: html(resets ? own.noRunOut : words.none(teTapeWords[locale][range === '30d' ? 'thirtyDays' : 'sevenDays'], false)) };
}

function conclusionLine(c: TE, event: QuotaEvent, selected: QuotaRow | undefined, now: number) {
  const locale = c.appearance.locale, words = teGlanceConclusion[locale], { kind } = event;
  const time = tapeEventTime(locale, event.at, now, kind === 'forecast', event.dateOnly, teTapeWeekdayWidth[locale]).text;
  const window = event.window ? teWindowWord(locale, event.window.wire) : '';
  const say = (name: string) => kind === 'forecast' || kind === 'reset' ? words[kind](name, time) : words[kind](time);
  // The sentence and, smaller and first to go, what it assumes.
  const [whole, basis] = [say(window), kind === 'forecast' ? teGlanceWords[locale].pace : ''];
  const strip = (text: string) => basis ? text.replace(basis, '').trimEnd() : text;
  const mark = kind === 'forecast' ? '<i class="te-badge te-warning" aria-hidden="true">!</i>' :
    `<i class="te-tape-event-mark" data-mark="${tapeEventMark(kind)}" aria-hidden="true"></i>`;
  const name = selected ? '' : `<button type="button" class="te-glance-event-name" data-act="glance-open" data-member="${html(event.row.id)}" title="${html(memberName(c, event.row))}">${nameHTML(memberName(c, event.row), 'b')}${chevron}</button> `;
  // #2067: a confirmed reset never gives up its status; only "extra" goes. A pay-as-you-go return gives up its bracket before
  // the name is cut. #2919: an announced reset drops "(unconfirmed)" when the line overflows; "announced" and its mark say it.
  const unbracketed = (text: string) => text.replace(/ ?[（(][^（()）]*[）)]$/, '');
  const status = kind === 'announced' || kind === 'confirmed';
  const main = status ? unbracketed(whole) : strip(whole);
  const compact = kind === 'announced' ? words.announcedShort(time) : kind === 'confirmed' ? unbracketed(words.confirmedShort(time)) :
    kind === 'overage' ? unbracketed(say('')) : strip(say(''));
  return `${mark}${name}<span data-estimate="${isTapeEstimate(event)}"${kind === 'announced' ? ' data-announced' : ''} data-compact="${html(compact)}" title="${html(whole)}">${html(main)}${
    status ? `<small data-status="${html(whole.slice(main.length))}">${html(whole.slice(main.length))}</small>` : ''}</span>${
    basis ? ` <small data-role="glance-basis">${html(basis)}</small>` : ''}`;
}

/** More subscriptions than lanes: those with something happening first, then one honest line about the others. */
function pickLanes(c: TE, visible: readonly QuotaRow[], { ordered: events, runOuts }: ReturnType<typeof quotaEvents>, now: number): { lanes: QuotaRow[]; rest: string } {
  if (c.rows.length <= PAGE_SIZE) return { lanes: [...visible], rest: '' };
  const words = teGlanceWords[c.appearance.locale], range = glanceRange(c.rows);
  const news = events.filter(event => newsRank(event) < 3 && event.at <= now + tapeSpan(range));
  const changing = new Set([...news].sort((a, b) => newsRank(a) - newsRank(b) || a.at - b.at).map(event => event.row));
  const lanes = [...new Set([...changing, ...c.rows.filter(readingCurrent)])].slice(0, PAGE_SIZE - 1);
  const rest = c.rows.filter(row => !lanes.includes(row) && row.account?.kind !== 'api');
  if (!rest.length) return { lanes, rest: '' };
  // Only a current reading gets a lane. With none drawn there is no "other", and nothing is known about changes.
  if (!lanes.length) return { lanes, rest: words.noneCurrent(c.rows.length) };
  const more = rest.filter(row => changing.has(row)).length, good = rest.filter(lasts).length, days = range === '30d' ? 30 : 7;
  // With a run-out past the days the strip draws, "none known" holds only for those days.
  const none = runOuts.some(event => event.at > now + tapeSpan(range)) ? words.restNoneWithin(rest.length, days) : words.restNone(rest.length);
  return { lanes, rest: more ? words.restChanges(more, days) : good === rest.length ? words.restLasts(good) :
    good ? words.restSome(good, rest.length) : none };
}

/** D757: the compact screen has one next event and a read-only strip under it. */
export function glanceConclusion(c: TE, selected: QuotaRow | undefined, visible: QuotaRow[], now: number) {
  const scope = selected ? [selected] : c.rows;
  const events = quotaEvents(c, scope, now);
  const left = unproven(c, selected, now);
  const { event, text, named } = conclusion(c, scope, events, now, left);
  const heading = `<h2 data-role="glance-conclusion" class="te-glance-conclusion">${event ? conclusionLine(c, event, selected, now) : text}</h2>`;
  if (!c.model) return heading;
  const { lanes, rest } = selected ? { lanes: visible, rest: '' } : pickLanes(c, visible, events, now);
  // Beside a sentence that names only the plan's quotas, a lane still usable would claim that the others last too.
  const drawn = selected && named ? { ...selected, windows: selected.windows.slice(0, 3).filter(window => !left.includes(window) || window.remaining === 0) } : selected;
  return heading + tapeHTML(c.model.data, lanes, drawn, now, glanceRange(c.rows), c.appearance.locale, c.local, undefined, (row, window) => window ? windowName(c, window) : memberName(c, row)) +
    (rest ? `<p class="te-glance-lanes-rest" data-role="glance-lanes-rest">${html(rest)}</p>` : '');
}

/** What does not fit is shortened, never cut: first the basis goes, then the window's name; a row's time loses "后", then the time itself.
 *  The sentence with everything used up loses its opening words, then the clock of a far date; after that only the name gives way. */
export function fitGlance(c: TE) {
  for (const time of [c.top, c.lower].flatMap(part => [...part.querySelectorAll<HTMLElement>('[data-forms]')])) {
    // A dense row's text shares its box with the number; a line under a bar is its own box.
    const clip = time.closest<HTMLElement>('.te-reading-clip') ?? time;
    for (const form of JSON.parse(time.dataset.forms!) as string[]) {
      time.textContent = form;
      if (clip.scrollWidth <= clip.clientWidth) break;
    }
  }
  // A name, plan or time that does not fit takes the room of the row's arrow first; the whole row stays a button.
  for (const title of c.top.querySelectorAll<HTMLElement>('.te-glance-row strong')) {
    const arrow = title.querySelector<HTMLElement>('.te-glance-chevron');
    if (!arrow) continue;
    const cut = () => [...title.querySelectorAll<HTMLElement>('.te-reading-name, small')].some(part => part.scrollWidth > part.clientWidth);
    const tag = title.querySelector<HTMLElement>('[data-expired-forms]');
    for (const form of tag ? JSON.parse(tag.dataset.expiredForms!) as string[] : ['']) {
      if (tag) tag.textContent = form;
      arrow.hidden = false;
      arrow.hidden = cut();
      if (!cut()) break;
    }
  }
  const line = c.lower.querySelector<HTMLElement>('[data-role=glance-conclusion]');
  const basis = line?.querySelector<HTMLElement>('[data-role=glance-basis]');
  const detail = line?.querySelector<HTMLElement>('[data-compact]'), name = line?.querySelector<HTMLElement>('b, .te-glance-earliest-name');
  if (!line) return;
  const announced = detail?.hasAttribute('data-announced');
  const cut = () => {
    if (!announced) return line.scrollWidth > line.clientWidth || !!name && name.scrollWidth > name.clientWidth;
    // #2919: measured with the name at its full width and in fractions: a cut of under a point already draws "…", and
    // scrollWidth, a whole number, can miss it.
    const member = name?.closest('button');
    if (member) member.style.flexShrink = '0';
    const over = detail!.getBoundingClientRect().right > line.getBoundingClientRect().right + .05;
    if (member) member.style.flexShrink = '';
    return over;
  };
  detail?.removeAttribute('data-tight');
  for (const around of line.querySelectorAll<HTMLElement>('[data-forms-around]')) {
    for (const [head, tail] of JSON.parse(around.dataset.formsAround!) as [string, string][]) {
      [around.firstElementChild!.textContent, around.lastElementChild!.textContent] = [head, tail];
      if (!cut()) break;
    }
  }
  if (basis) basis.hidden = false;
  // Where the status bracket has its own element, only the words before it are exchanged.
  const status = detail?.querySelector('small');
  const words = status ? detail!.firstChild! : detail;
  const full = !detail ? '' : status ? detail.title.slice(0, -status.dataset.status!.length) :
    basis ? detail.title.replace(basis.textContent!, '').trimEnd() : detail.title;
  if (words) words.textContent = full;
  if (status) status.textContent = status.dataset.status!;
  line.removeAttribute('aria-label');
  if (basis && cut()) basis.hidden = true;
  if (words && cut()) {
    words.textContent = detail!.dataset.compact!;
    // #2919: the announced reset's short form stands without its bracket.
    if (announced) status!.textContent = '';
  }
  // #2919: beside a long name such as "Claude Code" the short announced sentence can still be a few points too long.
  if (announced && cut()) detail!.setAttribute('data-tight', '');
  // What the line leaves out stays in its accessible name.
  if (words && (basis?.hidden || words.textContent !== full || announced && !status!.textContent))
    line.setAttribute('aria-label', [name?.textContent, detail!.title].filter(Boolean).join(' '));
}
