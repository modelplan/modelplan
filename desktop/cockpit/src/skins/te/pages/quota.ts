// SPDX-License-Identifier: MIT
import { fitName, nameHTML } from '../label.js';
import { cardFacts } from '../../../calendar-data.js';
import { dayOffset } from '../../../calendar-time.js';
import { moneyText } from '../../../prototype-data-adapter.js';
import { teCommonWords, tePageNames, teRangeNames } from '../../../strings/te/common.js';
import { teEdgeWords, teExpiryText, teForecastLead, teForecastWindow, teGapSpan, teGlanceConclusion, teGlanceWords, teHomeQuotaWords, teLongColumn, teMCPRemaining, teOverageReset, tePayAsYouGo, teQuotaWords, teReserveText, teResetText, teRunsOutAt, teShortReserveText, teTapeWords, teWindowPeriod, teWindowWord, teQuotaNoun, teSpelledDuration } from '../../../strings/te/quota.js';
import { expiredHeading, expiredRows, expiredStatus, expiryLead, isTapeEstimate, tapeEventMark } from '../quota-events.js';
import { compare } from '../overlays/comparison.js';
import { consentLocationsHTML, consentPanel } from '../overlays/consent.js';
import { hasConnected, hiddenState } from '../../../members.js';
import { unread } from '../overlays/empty.js';
import { bar, keptAfterFailure, nothingReadable, observation, observe, percent, rowBrand } from '../page.js';
import type { TEPage } from '../page.js';
import { columnRead, displayedWindow, isShort, lapsesAt, longColumn, monthlyQuota, headlineOf, PAGE_SIZE, planWide, quotaCells, stopsFirst } from '../quota.js';
import { renderHomeUsage } from '../quota-home-usage.js';
import type { QuotaRow, QuotaWindow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html, projectedRemaining, tapeEventTime, tapeHTML, tapeNoteText, tapePlateTime } from '../tape.js';
import { countdownOffset, eventNeighbours, plateOffset, readingOffset, tapeEventList, tapeView } from '../tape-input.js';
import { canPush } from '../tape-push.js';
import { countedDay, sameLocalDay } from '../usage.js';

/** A labelled window's line (#1849): the time is always written whole and only the label is cut; the title carries the full sentence. */
function labelReset(c: TE, label: string, time: string, reset: string, waiting: string, depleted: boolean) {
  const full = label + ' · ' + teResetText(c.appearance.locale, reset, depleted);
  const forms = reset === waiting ? '' :
    ` data-spelled="${html(time)}" data-compact="${html(teResetText(c.appearance.locale, waiting, false))}"`;
  return `<small class="te-label-reset" title="${html(full)}"><span class="te-label-name">${html(label)}</span><span class="te-label-time"${forms}> · ${html(time)}</span></small>`;
}

/** ZCode's MCP calls left (#3028), only while the reading beside them is the observed one: after the reset, or in a preview
 *  that projects another allowance, the row keeps its plain name. */
function callsLeft(c: TE, window: QuotaWindow, row: QuotaRow, now: number): string | undefined {
  const { limitKey, mcpRemaining } = window.wire;
  if (limitKey !== 'mcp' || mcpRemaining == null || window.remaining === null) return undefined;
  const at = now + readingOffset(c, now);
  if (window.reset <= at || projectedRemaining(window, row.stale || window.stale ? now : at, now) !== window.remaining) return undefined;
  return teMCPRemaining(c.appearance.locale, mcpRemaining);
}

/** A window row's name as HTML, on one subscription's page. Only there does the MCP count stand: a labelled value cell keeps
 *  the plain name, and the Glance shows no count. The count is a number of the reading, so an old or kept one is greyed. */
function rowName(c: TE, window: QuotaWindow, row: QuotaRow, now: number): string {
  const count = callsLeft(c, window, row, now);
  const name = html(count ?? c.local(window.wire.label));
  return count && (row.stale || window.stale) ? `<span class="te-muted">${name}</span>` : name;
}

export function value(c: TE, window: QuotaWindow | undefined, row: QuotaRow, now: number, showLabel: boolean | string, emphasized: boolean, compactWindow = '', narrow = false): string {
  if (!window || window.remaining === null) return '<span class="te-missing"></span>';
  // A one-time grant ends at its expiry and never resets: a scrubbed moment past it shows no quota.
  const expiry = lapsesAt(window) - now - readingOffset(c, now);
  if (expiry <= 0) return '<span class="te-missing"></span>';
  const stale = row.stale || window.stale;
  const keptWindow = window.stale && !row.stale;
  // #2914: the failed subscription's page keeps the reading and its bar. The cause below gives the only time, the last good read.
  const failedDetail = c.scope === row.id && (row.failed || keptAfterFailure(row));
  const remaining = projectedRemaining(window, stale ? now : now + readingOffset(c, now), now)!;
  const amount = c.showUsed ? 100 - remaining : remaining;
  // Design review #1716 r2: the reading and its bar follow the actual remaining amount (100% lights all 12 cells). A
  // window the engine calls full may run over (AUD-07), so it is never written as used up.
  const number = !window.full && !c.showUsed && amount === 0 ? c.text('used') : String(Math.round(amount));
  const until = window.reset - now - readingOffset(c, now);
  // A window that has reset by the preview's instant has no countdown, whatever time the plate shows.
  const left = window.reset - now - countdownOffset(c, now);
  const waiting = !failedDetail && !keptWindow && until > 0 && left > 0 ? c.since(left / 60_000) : '';
  const label = typeof showLabel === 'string' ? showLabel : showLabel ? c.local(window.wire.label) : '';
  // After the month's prefix the line runs on: no capital, and the short word for a time nobody knows.
  const monthPrefix = label === teLongColumn[c.appearance.locale].prefix;
  // The month prefix and narrow billed lines keep the short units. Other named lines are measured after rendering.
  const reset = monthPrefix || (narrow && window.full && remaining <= 0) ? waiting : teSpelledDuration(waiting);
  const seconds = window.wire.durationSeconds;
  const needle = reset && seconds ? Math.round(percent(until / (seconds * 10)) / 100 * 11) : undefined;
  // Design review #1716 r3 (AUD-07): at the limit but able to run over reads 0%, with "超额按量 · …后恢复" below.
  const overage = window.full && remaining <= 0;
  const sentence = overage && (reset || failedDetail) ? teOverageReset(c.appearance.locale, reset, narrow) :
    !reset ? '' :
    teResetText(c.appearance.locale, reset, remaining === 0 && !showLabel);
  const description = monthPrefix ? sentence.replace(/^In /, 'in ') : sentence;
  const words = teQuotaWords[c.appearance.locale];
  const unknownWords = monthPrefix ? words.unknownAfterLabel : words.unknownReset;
  // Beside a window label the longer sentence cuts the label, so that line keeps the shorter words.
  const besideLabel = monthPrefix ? words.unknownAfterLabel : words.unknownBesideLabel;
  // A line in a narrow column says itself in full on pointing.
  const whole = (text: string) => narrow ? ` title="${html(text)}"` : '';
  const joined = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  // In a narrow column the line under a kept figure says when it was read: the time today, else the date.
  const readWords = () => {
    const at = Date.parse(window.wire.observedAt ?? '') || row.observed;
    if (!Number.isFinite(at)) return '';
    const date = new Date(at);
    return teGlanceWords[c.appearance.locale].read(dayOffset(now, at) === 0 ? c.shortTime(at) : (date.getMonth() + 1) + '/' + date.getDate());
  };
  // #3028: a kept MCP count is an old figure in its row's name, so that row's line also says when it was read.
  const keptCount = showLabel === false && !narrow && keptWindow && !!callsLeft(c, window, row, now);
  const keptLine = !keptWindow ? '' : narrow ? joined(label, readWords()) :
    joined(label, words.noNewReading, keptCount ? readWords() : '');
  const unknownReset = !Number.isFinite(window.reset);
  const unit = /^\d+$/.test(number) ? '%' : '';
  const gap = !c.tapeOffset && gapStart(window, row, now) !== null;
  const recoveredOverage = !row.stale && window.full && window.remaining === 0 && remaining === 100;
  const reading = `<b${unit ? '' : ' class="te-used-up"'}><span data-role="reading-number">${html(number)}<sup>${unit}</sup></span></b>`;
  const readingButton = gap ? `<button type="button" class="te-gap-reading" data-act="quota-gap"
    data-gap-row="${html(row.id)}" data-gap-window="${html(window.wire.id)}"
    aria-label="${html(teEdgeWords[c.appearance.locale].inspect + ' · ' + c.local(row.row.name) + ' · ' + c.local(window.wire.label) + ' · ' + number + unit)}"
    aria-pressed="${c.gap?.row === row.id && c.gap.window === window.wire.id}">${reading}</button>` : reading;
  return `<span class="te-value${(emphasized || recoveredOverage) && !stale ? '' : ' te-secondary'}${keptWindow ? ' te-muted' : ''}" data-role="quota-value" data-reading="${html(row.id + ':' + window.wire.id)}"
      ${!stale && !row.failed ? `data-reading-value="${Math.round(amount)}" ${unit ? 'data-reading-unit="%"' : ''}` : ''}
      data-remaining="${remaining}" data-reset="${window.reset}" data-reading-owner="${html(row.id)}">
      <span class="te-reading-clip">${readingButton}${compactWindow ? `<small class="te-window-name" title="${html(compactWindow)}">${html(compactWindow)}</small>` : ''}
      ${window.runOut && !c.tapeOffset ? '<i class="te-badge te-warning">!</i>' : ''}</span>
      ${bar(amount, 12, needle)}
      ${failedDetail ? (overage ? `<small class="te-overage-reset">${html(description)}</small>` : '') :
        keptWindow ? `<small class="te-kept-line"${whole(keptLine)}>${html(keptLine)}</small>` :
        expiry < Infinity ? `<small>${label ? html(label) + ' · ' : ''}<span>${html(teExpiryText(c.appearance.locale, c.since((lapsesAt(window) - now - countdownOffset(c, now)) / 60_000)))}</span></small>` :
        unknownReset ? (label ? `<small class="te-label-reset" title="${html(joined(label, besideLabel))}"><span class="te-label-name">${html(label)}</span><span class="te-label-time"> · <span>${besideLabel}</span></span></small>` :
          `<small${whole(joined(label, unknownWords))}>${label ? html(label) + ' · ' : ''}<span>${unknownWords}</span></small>`) :
        label && description && !overage ? labelReset(c, label, description, reset, waiting, remaining === 0) :
        label || description ? `<small${overage ? ` class="te-overage-reset"${!narrow ? '' : ` title="${html(teOverageReset(c.appearance.locale, reset))}"`}` : ''}>${html(joined(label, description))}</small>` : ''}</span>`;
}

/** Q15: used share minus elapsed share. More than 5 points above is "above even pace", more than 5 below is "below"; within 5 nothing. */
const PACE_MARGIN = 5;

export function quotaPace(c: TE, window: QuotaWindow, row: QuotaRow, now: number, basis = true) {
  if (row.stale || window.stale || window.full) return '';
  const remaining = projectedRemaining(window, now + readingOffset(c, now), now);
  const until = window.reset - now - readingOffset(c, now);
  const duration = (window.wire.durationSeconds ?? 0) * 1000;
  if (remaining === null || !(until > 0 && until <= duration)) return '';
  const words = teQuotaWords[c.appearance.locale];
  if (remaining === 0) return words.waitForReset;
  // A trusted early run-out replaces the comparison with the one number the conclusion line also states.
  if (window.runOut && !c.tapeOffset) {
    const locale = c.appearance.locale;
    return teRunsOutAt(locale, tapeEventTime(locale, window.runOut, now, true), basis);
  }
  const difference = (100 - remaining) - 100 * (duration - until) / duration;
  return difference > PACE_MARGIN ? words.fasterPace : difference < -PACE_MARGIN ? words.slowerPace : '';
}

/** The note beside a window's reading: its pace, or why the number's place is empty (#2988). */
const windowNote = (c: TE, window: QuotaWindow, row: QuotaRow, now: number) =>
  window.remaining === null ? teTapeWords[c.appearance.locale].tapeNoReading : quotaPace(c, window, row, now);

export function windowRow(c: TE, window: QuotaWindow, row: QuotaRow, now: number): string {
  const period = teWindowPeriod(c.appearance.locale, window.wire.durationSeconds, c.local(window.wire.label));
  const pace = windowNote(c, window, row, now);
  return `<div class="te-window-row" role="row"><span class="te-window-label" role="rowheader">
      <b>${rowName(c, window, row, now)}</b>${period ? `<small>${html(period)}</small>` : ''}</span>
      <span role="cell">${value(c, window, row, now, false, true)}</span>
      <span class="te-muted" role="cell">${html(pace)}</span></div>`;
}

/** Spec §2 按量最后 / design review #1716 r3: credits, or a plan window at its limit that may run over (AUD-07). Go decides it
 *  for now; a scrubbed moment is still projected here (Q3). */
export function payAsYouGo(c: TE, row: QuotaRow, now: number) {
  if (!c.tapeOffset || row.account?.kind === 'api') return row.display.payAsYouGo;
  return row.windows.filter(planWide).some(window => window.full && (projectedRemaining(window, now + readingOffset(c, now), now) ?? 0) <= 0);
}
/** A name in the availability line, marked（按量）when it is billed per use. */
export function availableName(c: TE, row: QuotaRow, now: number) {
  const name = c.local(row.row.name);
  return payAsYouGo(c, row, now) ? tePayAsYouGo(c.appearance.locale, name) : name;
}

export function availableRows(c: TE, now: number) {
  // Go decides who is available now and in which order. A scrubbed moment projects the same readings forward (Q3): every
  // plan window has room or may run over (AUD-07); an exhausted hard limit always wins (Codex review #1716).
  const metered = (row: QuotaRow) => payAsYouGo(c, row, now);
  return c.rows.filter(row => {
    if (!c.tapeOffset || row.account?.kind === 'api') return row.display.available;
    const windows = row.windows.filter(window => planWide(window) && window.remaining !== null);
    return row.display.readingUsable && windows.length > 0 &&
      windows.every(window => window.full || projectedRemaining(window, now + readingOffset(c, now), now)! > 0);
  }).sort((a, b) => Number(metered(a)) - Number(metered(b)) || Number(a.display.order > b.display.order) - Number(a.display.order < b.display.order));
}

export function gapStart(window: QuotaWindow, row: QuotaRow, now: number) {
  if (row.stale || window.stale || window.full || window.remaining === null || !(window.reset > now)) return null;
  const start = window.remaining === 0 ? now : window.runOut;
  return start !== null && start < window.reset ? start : null;
}

/** Q23: null means the engine has not established whether the window lasts through the gap.
    'reset' means its own reset falls too early to say: it lasts until then but no longer (#2005), or the cycle is over before
    the gap starts and cannot rule anything out (#2017). Nothing is forecast past a reset. */
function lastsThrough(candidate: QuotaWindow, from: number, until: number): boolean | 'reset' | null {
  // Without a reset (NaN) a full window or a pace has no horizon, so it is no evidence either way.
  const toUntil = candidate.reset >= until ? true : candidate.reset < until ? 'reset' : null;
  if (candidate.stale || candidate.remaining === null) return null;
  if (candidate.reset <= from) return 'reset';
  const at = candidate.forecastAt ?? candidate.runOut;
  if (candidate.full) return toUntil ?? (at !== null && at >= until ? true : null);
  if (at !== null) return at >= until;
  if (candidate.remaining === 0 || candidate.pace === 'exhausted') return false;
  if (candidate.pace === 'on_track' || candidate.pace === 'surplus' || candidate.pace === 'full') return toUntil;
  return null;
}

/** The gap page's second line (TS §13): the first line that holds. Facts only; it never says which one to use first (D756). */
function gapCover(c: TE, row: QuotaRow, window: QuotaWindow, start: number, now: number) {
  const words = teEdgeWords[c.appearance.locale];
  const covering: QuotaRow[] = [];
  let unknown = false;
  for (const other of c.rows) {
    if (other === row || other.consent || other.account?.kind === 'api') continue;
    const windows = other.windows.filter(planWide);
    if (!other.display.readingUsable || windows.length === 0) { unknown = true; continue; }
    const coverage = windows.map(candidate => lastsThrough(candidate, start, window.reset));
    if (coverage.includes(false)) continue;
    // A shorter window may reset before or during the gap when another plan window of the subscription reaches the gap's end.
    if (coverage.includes(null) || !coverage.includes(true)) unknown = true;
    else covering.push(other);
  }
  // Subscription order (the number keys); pay-as-you-go ones last.
  const ordered = [...covering.filter(other => !payAsYouGo(c, other, now)), ...covering.filter(other => payAsYouGo(c, other, now))];
  if (ordered.length) return words.through + ordered.map(other => availableName(c, other, now)).join(c.text('listSeparator')) + words.atPace;
  return unknown ? words.unknownCover : words.nobodyCovers;
}

function gapDetails(c: TE, now: number, visible: QuotaRow[], selected: QuotaRow | undefined) {
  const row = c.rows.find(item => item.id === c.gap?.row);
  const window = row?.windows.find(item => item.wire.id === c.gap?.window);
  if (!row || !window) return '';
  const start = gapStart(window, row, now);
  if (start === null) return '';
  const locale = c.appearance.locale, words = teEdgeWords[locale], duration = window.reset - now;
  const position = 100 * (start - now) / duration;
  const cover = html(gapCover(c, row, window, start, now));
  if (window.remaining === 0 && c.model) {
    const label = c.local(window.wire.label);
    const parts = { name: c.local(row.row.name), window: teQuotaNoun(locale, label, true), reset: tapeEventTime(locale, window.reset, now).text };
    const caption = words.exhausted.replace(/\{(name|window|reset)\}/g, (_, key: keyof typeof parts) => parts[key]);
    return `<section data-role="te-quota-gap"><h2 class="te-gap-caption"><span title="${html(caption)}">${html(caption)}</span>
      <small>${words.gap} ${c.since((window.reset - now) / 60_000)}</small></h2>
      <p class="te-tape-note te-muted">${cover}</p>
      ${tapeHTML(c.model.data, visible, selected, now, c.range, c.appearance.locale, c.local, { row, window })}</section>`;
  }
  const word = teWindowWord(locale, window.wire);
  const sentence = words.projectedGap.replace(/\{(name|window|span)\}/g, (_, key: 'name' | 'window' | 'span') => key === 'name' ? c.local(row.row.name) :
    key === 'window' ? teQuotaNoun(locale, word) :
      teGapSpan(c.appearance.locale, window.reset - start));
  return `<section data-role="te-quota-gap"><h2 class="te-gap-caption"><span title="${html(sentence)}">${html(sentence)}</span></h2>
    <p class="te-tape-note te-muted">${cover}</p>
    <div class="te-gap-track"><i class="te-gap-run" data-tape-right="${100 - position}%"></i>
      <i class="te-gap-dot" data-tape-left="${position}%" title="${words.expected} · ${html(tapeEventTime(locale, start, now, true).text)}"></i>
      <i class="te-gap-band" data-tape-left="${position}%" title="${words.gap}"></i>
      <i class="te-gap-reset" data-role="te-gap-reset" title="${teTapeWords[c.appearance.locale].tapeRecovery} · ${html(tapeEventTime(locale, window.reset, now).text)}"></i></div></section>`;
}

/** The engine's own readers-off message, shown in the Deck while there are no rows. It is never replaced by the first-run empty state. */
export function readersOffMessage(c: TE) {
  if (c.rows.length) return undefined;
  const summary = c.model?.data.projection.rowsSummary;
  return summary?.state === 'readers_off' ? summary.text : c.readersOffText;
}

export function conclusions(c: TE, selected: QuotaRow | undefined, visible: QuotaRow[], now: number, waiting: boolean) {
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.preview && key && !c.holdingDial) return compare(c, key);
  if (selected?.consent || waiting || c.scope.startsWith('consent:')) return consentPanel(c);
  // #2592: a kept reading after a failed read says why under its grey numbers, and offers the retry, like a failed one.
  if (selected && (selected.failed || keptAfterFailure(selected))) return unread(c, selected, now);
  const readersOff = readersOffMessage(c);
  if (readersOff) return `<h2>${html(c.local(readersOff))}</h2><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  const hidden = !c.rows.length && c.model ? hiddenState(c.model.data, c.detected) : undefined;
  const hiddenBlock = (role: string, title: string, note: string) => `<h2 data-role="${role}">${title}</h2><p class="te-muted">${note}</p><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  if (hidden === 'all') return hiddenBlock('te-all-hidden', teEdgeWords[c.appearance.locale].allHidden, teEdgeWords[c.appearance.locale].allHiddenNote);
  // macrevb-1785-1: nothing to show while the host says the engine is busy (a restart after a crash, a slow first read):
  // a quiet waiting line, not the empty "no subscriptions" state. The host decides busy; this only displays it.
  if (!c.rows.length && c.engineBusy) return `<h2 data-role="te-engine-busy">${teEdgeWords[c.appearance.locale].busy}</h2><p class="te-muted">${teEdgeWords[c.appearance.locale].busyNote}</p>`;
  if (hidden) return hiddenBlock('te-some-hidden', teEdgeWords[c.appearance.locale].noQuota, teEdgeWords[c.appearance.locale].someHiddenNote);
  if (!c.rows.length && c.model && hasConnected(c.model.data)) return `<h2 data-role="te-no-quota">${teEdgeWords[c.appearance.locale].noQuota}</h2><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  // Quota, Usage and Where draw the shared empty state in the upper glass; Models keeps this block under its bare title.
  if (!c.rows.length) return c.screenPage !== 3 ? '' : `<h2>${teEdgeWords[c.appearance.locale].noSubscriptions}</h2><p class="te-muted">${teEdgeWords[c.appearance.locale].empty}</p><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  const gap = c.gap && !c.tapeOffset ? gapDetails(c, now, visible, selected) : '';
  if (gap) return gap;
  const { current, next } = eventNeighbours(c);
  const locale = c.appearance.locale, words = teQuotaWords[locale], events = teGlanceConclusion[locale];
  // #2990: kept numbers of failed reads give no run-out, reset or availability conclusion.
  const unreadable = !selected && nothingReadable(c.rows);
  const old = expiredRows(selected ? [selected] : c.rows);
  const headline = headlineOf(selected ? [selected] : c.rows);
  const found = unreadable ? undefined : selected ? old[0]?.display.availabilityNotice : c.rows.reduce<QuotaRow['display']['availabilityNotice']>((best, row) => {
    const candidate = row.consent ? undefined : row.display.availabilityNotice;
    return candidate && (candidate.showWithAvailable || !c.rows.some(item => item.display.available)) &&
      (!best || candidate.priority > best.priority) ? candidate : best;
  }, undefined);
  // #3206: beside the headline only the expiry notice still counts; "availability unknown" would contradict it.
  const notice = headline && !found?.showWithAvailable ? undefined : found;
  // #2708: one subscription's page names it; the All view names the old ones only beside a usable reading, as the engine does.
  const named = notice?.showWithAvailable &&
    (selected || c.rows.some(row => row.display.readingUsable && !old.includes(row)));
  const noticeHeading = notice && (named ? expiredHeading(c, old) : c.local(notice.heading));
  // Keep the engine's expiry notice ahead of routine resets; a run-out or a return comes first, with the notice behind it.
  const event = c.tapeOffset ? current : unreadable ? undefined : !notice ? next : notice.showWithAvailable ? expiryLead(tapeEventList(c), now) :
    next?.kind === 'forecast' || next?.kind === 'overage' ? next : undefined;
  const fallback = noticeHeading ?? (unreadable ? words.unreadNow : headline ? c.local(headline.text) :
    c.rows.every(row => row.display.readingUsable && !row.display.available) ? events.unavailable :
      events.none(teRangeNames[locale][c.range], c.range === 'today'));
  const eventName = event && c.local(event.row.row.name);
  const bank = event ? Math.floor(c.rows.indexOf(event.row) / PAGE_SIZE) : 0;
  const pageNote = !selected && bank !== c.page ? events.page(bank + 1) : '';
  // Spec section 5: in the preview the time is on the plate, so the event text carries none.
  // #2086: the Deck conclusion line writes the Chinese weekday as one character; row notes and Glance keep two.
  const when = (week = false) => c.tapeOffset ? '' : tapeEventTime(locale, event!.at, now, week, event!.dateOnly).text;
  // #3050: with one subscription selected no name leads the line, so an English event starts it with a capital.
  // #3192: a forecast opens with what it assumes, so that sentence starts there and keeps its lower case.
  const pace = event?.kind === 'forecast' ? teForecastLead[locale] : '';
  const lead = (text: string) => selected && !pace && !c.tapeOffset && locale === 'en' ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  const eventText = event && (() => {
    const time = when(event.kind === 'forecast');
    const window = event.window ? (event.kind === 'forecast' ? teForecastWindow : teWindowWord)(locale, event.window.wire) : '';
    const detail = event.kind === 'forecast' || event.kind === 'reset' ? events[event.kind](window, time) : events[event.kind](time);
    return lead(detail + pageNote);
  })();
  // Spec section 5: the shorter form leaves out the window name, or an announced reset's "(unconfirmed)";
  // fitQuotaConclusion takes it when the line overflows.
  const compact = event?.kind === 'forecast' ? events.forecast('', when(true)) :
    event?.kind === 'reset' && event.window ? events.reset('', when()) + pageNote :
    event?.kind === 'overage' ? events.overageShort(when()) + pageNote :
    event?.kind === 'announced' ? events.announcedShort(when()) + pageNote : '';
  // #2501: a billed quota's line has one more step, for when the short form would still cut the subscription's name.
  const tight = event?.kind === 'overage' ? events.overageTight(when()) + pageNote : '';
  // #2919: what the preview's announced line may still give up, in this order (fitQuotaConclusion). The title keeps all.
  const announced = event?.kind !== 'announced' ? '' : ' data-announced' + (c.tapeOffset ?
    ` data-unpaged="${html(events.announcedShort(''))}" data-brief="${html(events.announcedBrief)}"` : '');
  const eventHTML = event && eventText ? `<i class="te-tape-event-mark" data-mark="${tapeEventMark(event.kind)}" aria-hidden="true"></i>${
    pace ? `<small data-role="pace-lead">${html(pace)}</small>` : ''}${
    selected ? '' : `<button type="button" class="te-tape-event-name" data-act="tape-member" data-member="${html(event.row.id)}" title="${html(eventName)}">${html(eventName)}</button> `
  }<span${compact ? `${event.kind === 'forecast' ? ' data-role="deck-run-out"' : ''} data-compact="${html(lead(compact))}"${tight ? ` data-tight="${html(lead(tight))}"` : ''} title="${html(eventText)}"` : ''}${announced} data-estimate="${isTapeEstimate(event)}">${html(eventText)}</span>` : '';
  const previewAt = c.tapeOffset ? new Date(now + plateOffset(c)) : null;
  // #2702: previewing a date-only announcement itself, the plate says its day without a clock.
  const stamp = !previewAt ? '' : current?.dateOnly ? tapeEventTime(locale, current.at, now, false, true).text :
    tapePlateTime(locale, previewAt.getTime(), now, c.shortTime(previewAt.getTime()));
  const preview = teCommonWords[locale].previewBadge.trimEnd();
  const fullEvent = eventText ? pace + [selected ? '' : eventName, eventText].filter(Boolean).join(' ') : '';
  const heading = previewAt ? [preview + ' ' + stamp, fullEvent].filter(Boolean).join(' · ') : fullEvent || fallback;
  // The conclusion is one line (spec section 5, D756): an announced reset's reason or a notice's detail runs on at its end,
  // and beside an event the notice stays in the line's full text. Nothing is drawn below it, across the divider.
  const noticeDetail = notice?.detail ? c.local(notice.detail) : '';
  const noticeLine = previewAt || !notice ? '' : [event ? noticeHeading : '', noticeDetail].filter(Boolean).join(' · ');
  const note = c.note ? tapeNoteText(locale, c.note, c.local) : '';
  const title = [heading, note || noticeLine].filter(Boolean).join(' · ');
  const stampHTML = previewAt ? `<span class="te-tape-preview"><span data-role="tape-preview-word">${preview}</span> <span class="te-tape-plate">${html(stamp)}</span></span>` : '';
  // #2708: names that do not fit the line give way to their number (fitQuotaConclusion); the title keeps them.
  const headingHTML = named && heading === noticeHeading ?
    `<span data-compact="${html(events.expiredCount(old.length))}" title="${html(heading)}">${html(heading)}</span>` : html(heading);
  const factHTML = previewAt ? stampHTML + (eventHTML ? ' · ' + eventHTML : '') : eventHTML || headingHTML;
  const more = note ? `<span class="te-tape-note">${html(note)}</span>` : !previewAt && !event && noticeDetail ? `<span>${html(noticeDetail)}</span>` : '';
  const lineHTML = factHTML + (more ? `<small class="te-conclusion-more"> · ${more}</small>` : '');
  const shape = note || previewAt ? '' : event?.kind === 'forecast' ? ' te-run-out-conclusion' : more ? ' te-notice-conclusion' : '';
  const navigation = `<span class="te-tape-event-controls">
      ${previewAt ? `<button type="button" class="te-tape-back" data-act="tape-now">${words.backToNow}</button>` : ''}
      <button type="button" data-act="tape-previous" aria-label="${words.previousEvent}"${previewAt ? '' : ' disabled'}><i aria-hidden="true"></i></button>
      <button type="button" data-act="tape-next" aria-label="${words.nextEvent}"${next ? '' : ' disabled'}><i aria-hidden="true"></i></button></span>`;
  return `<h2 class="te-quota-conclusion${shape}" title="${html(title)}">${lineHTML}</h2>${navigation}` +
    (c.model ? tapeHTML(c.model.data, visible, selected, now, c.range, c.appearance.locale, c.local, undefined, { ...tapeView(c), strip: true, plate: stamp, more: canPush(c) }) : '');
}

type Reserve = ReturnType<typeof cardFacts>;

/** Q2, D943: a subscription that lost its last valid reading. The number place holds one inverted "?"; no "!", no bar, no time. */
const lostReading = (row: QuotaRow) => row.failed && !row.display.balance && row.windows.every(window => window.remaining === null);
const neverReadMark = () => '<span class="te-value te-secondary" data-role="never-read"><span class="te-reading-clip"><b><i class="te-badge" aria-hidden="true">?</i></b></span></span>';

const rowsInView = 4;

function quotaPlan(c: TE, row: QuotaRow, now: number) {
  const plan = row.account?.plan.name ? c.local(row.account.plan.name) : '';
  const billing = row.account?.kind === 'api' && !row.display.balance ? c.text('payAsYouGo') : '';
  return observe(c, row, now) || billing || plan;
}

function singleWindows(c: TE, row: QuotaRow, now: number, reserve: Reserve) {
  const words = teHomeQuotaWords[c.appearance.locale];
  const expiry = reserve?.expiries[0];
  const deadline = expiry ? words.reserveExpires.replace('{when}', c.since((expiry - now) / 60_000)) : '';
  const tightest = displayedWindow(row);
  // The order of Quota All's columns (#3016): 5 hours, then the week, then the rest.
  const rank = (window: QuotaWindow) => planWide(window) && window.wire.durationSeconds === 18_000 ? 0 :
    planWide(window) && window.wire.role === 'weekly' ? 1 : 2;
  const rows = [...row.windows].sort((a, b) => rank(a) - rank(b)).map(window => {
    const period = teWindowPeriod(c.appearance.locale, window.wire.durationSeconds, c.local(window.wire.label));
    // A run-out is a fact on the first line; what it assumes stands under it.
    const [note, basis = ''] = windowNote(c, window, row, now).split(/ ?[（(]/);
    return `<div class="te-home-window-row te-window-row" role="row"><span class="te-home-window-label" role="rowheader">
      <b class="te-home-line-one">${rowName(c, window, row, now)}</b><small class="te-home-line-two" title="${html(period)}">${html(period)}</small>
      </span><span role="cell">${value(c, window, row, now, false, window === tightest)}</span>
      <span class="te-home-window-note" role="cell"><small class="te-home-line-one${basis ? ' te-home-fact' : ''}">${html(note)}</small>${
        basis ? ` <small class="te-home-line-two">${html(basis.replace(/[）)]$/, ''))}</small>` : ''}</span></div>`;
  });
  if (reserve) rows.push(`<div class="te-home-window-row" role="row">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${words.reserve}</b></span>
    <span class="te-home-reserve" role="cell">${reserve.count === null ? '' : `<b class="te-home-line-one">${reserve.count}<sup>${words.reserveUnit}</sup></b>`}</span>
    <span class="te-home-window-note" role="cell"><small class="te-home-line-one">${html(deadline)}</small></span></div>`);
  // #3289: a pay-as-you-go wallet, current or kept; the engine writes every word.
  const wallet = row.display.balance;
  const billing = wallet && (c.readingIndicator || !quotaPlan(c, row, now).includes(c.text('payAsYouGo')))
    ? `<small>${html(c.text('payAsYouGo'))}</small>` : '';
  if (wallet) rows.unshift(`<div class="te-home-window-row" data-role="quota-home-balance" role="row">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(c.local(wallet.label))}</b></span>
    <span class="te-value te-payg-value" role="cell"><span class="te-reading-clip"><b>${html(c.local(wallet.amount))}</b></span>${billing}</span>
    <span class="te-home-window-note" role="cell"><small class="te-home-line-one">${html(c.local(wallet.read))}</small></span></div>`);
  return rows;
}

// #2501: a column named after the plan shows the plan's own window whenever it has a reading, even where the engine put a
// model's window there. The titles and the cells both ask here, so a month never stands under "Week".
// #3113: without the window a column is named after, the plan's window that the engine sorts into that column stands there.
function planSlot(row: QuotaRow, window: QuotaWindow | undefined, index: number): QuotaWindow | undefined {
  if (!window || planWide(window)) return window;
  const own = row.windows.filter(candidate => planWide(candidate) && candidate.remaining !== null);
  return own.find(candidate => candidate.wire.role === (index === 0 ? 'session' : 'weekly')) ??
    (index === 1 ? own.find(candidate => monthlyQuota(candidate.wire)) : undefined) ??
    own.filter(candidate => isShort(candidate.wire) === (index === 0)).sort(stopsFirst)[0] ?? window;
}
const columnCells = (row: QuotaRow) => quotaCells(row).fields.map((window, index) => planSlot(row, window, index));

function reserveFor(c: TE, row: QuotaRow, now: number) {
  return c.model && row.account ? cardFacts(c.model.data, { key: row.id, row: row.row, account: row.account, unstable: false }, now) : null;
}

function singleDetail(c: TE, row: QuotaRow, now: number, usage: ReturnType<typeof renderHomeUsage>) {
  const rows = [...singleWindows(c, row, now, reserveFor(c, row, now)), ...usage.detailRows(row)];
  const overflow = rows.length > rowsInView;
  const top = `<div class="te-home-single te-home-window-scroll${row.stale ? ' stale' : ''}" role="rowgroup"
    data-role="quota-home-window-scroll" data-scope="${html(row.id)}" aria-label="${html(teHomeQuotaWords[c.appearance.locale].windows)}"
    ${overflow ? ' tabindex="0"' : ''}>${rows.join('')}</div>`;
  return { top, total: rows.length };
}

function quotaRows(c: TE, selected: QuotaRow | undefined, visible: readonly QuotaRow[], now: number, currentDay: boolean, countedAt = NaN): { top: string; total?: number } {
  const usage = renderHomeUsage(c, currentDay, countedAt, now);
  if (selected && !selected.consent && !lostReading(selected)) return singleDetail(c, selected, now, usage);
  // F05: the engine emits no spend history for pay-as-you-go sources (cockpit_history.go admits only Codex, Claude Code,
  // OpenCode and ZCode), so a PAYG row shows its verified wallet and never a Today / 7 days spend it cannot attribute.
  const paygValue = (amount: string | null, label: string) => {
    if (amount === null) return '<span class="te-missing"></span>';
    return `<span class="te-value te-payg-value"><span class="te-reading-clip"><b>${html(amount)}</b></span><small>${html(label)}</small></span>`;
  };
  const long = longColumn(visible, columnCells);
  // The column title names a window that belongs there; any other one names itself. A month beside weeks is "月 · …".
  const cellLabel = (window: QuotaWindow | undefined, index: number): boolean | string => !!window && (
    planWide(window) && index === 1 && monthlyQuota(window.wire) ? long === 'both' && teLongColumn[c.appearance.locale].prefix :
      !planWide(window) || window.wire.role !== (index === 0 ? 'session' : 'weekly'));
  const top = (selected ? [selected] : visible).map((row, index) => {
    const name = c.local(row.row.name);
    const plan = row.account?.plan.name ? c.local(row.account.plan.name) : '';
    const reserve = reserveFor(c, row, now);
    const spare = reserve?.count ? teReserveText(c.appearance.locale, reserve.count) : '';
    const expired = !selected && expiredStatus(c, row, now);
    const reading = expired || observe(c, row, now);
    const status = reading || [plan, spare].filter(Boolean).join(' · ');
    const failed = !expired && (row.failed || keptAfterFailure(row));
    const shortReserve = !reading && plan && reserve?.count ? teShortReserveText(c.appearance.locale, reserve.count) : '';
    const compact = failed ? observe(c, row, now, true) : shortReserve && `${plan} · ${shortReserve}`;
    const fallback = shortReserve ? ` data-spare="${html(spare)}"` : '';
    const statusHTML = !selected && compact ?
      `<small class="te-name" title="${html(status)}" data-compact="${html(compact)}"${fallback}>${html(status)}</small>` : nameHTML(status, 'small');
    const summary = `<strong>${rowBrand(c, row)}<span>
        ${nameHTML(name, 'span', 'te-reading-name')}
        ${statusHTML}</span></strong>`;
    const readingClass = 'te-reading' + (row.stale ? ' stale' : '');
    if (selected && lostReading(row)) return `<div class="te-reading" role="row">${summary}</div>`;
    if (selected && !row.consent) {
      return `<div class="${readingClass} te-window-list" role="rowgroup">
        <div role="row">${summary}</div>${row.windows.map(window => windowRow(c, window, row, now)).join('')}</div>`;
    }
    const api = row.account?.kind === 'api' && !!row.account.credits;
    const payg = api ? [paygValue(moneyText(row.account?.credits ?? null, c.appearance.locale), c.text('walletBalance')),
      '<span class="te-missing"></span>',
      `<span class="te-value te-payg-value te-payg-copy"><span class="te-reading-clip"><b>${c.text('payAsYouGo')}</b></span><small>${c.text('noReset')}</small></span>`] : null;
    const { fields, tightest } = quotaCells(row);
    const at = row.stale ? now : now + readingOffset(c, now);
    const readings = usage && !row.consent && !api ? row.windows.flatMap(window => {
      const remaining = projectedRemaining(window, window.stale ? now : at, now);
      // #3104: value() draws nothing for a grant lapsed at the shown instant, so such a grant takes no column.
      return remaining === null || lapsesAt(window) <= now + readingOffset(c, now) ? [] : [{ window, remaining }];
    }) : [];
    const extra = readings.filter(({ window, remaining }) => !planWide(window) &&
      ((remaining === 0 && !window.full) || readings.every(other => other.window === window || remaining < other.remaining)))
      .sort((a, b) => a.remaining - b.remaining)[0]?.window;
    // Without a plan window the model's window stays, unless it has moved to Usage.
    const slots = fields.map((window, index) => {
      const shown = planSlot(row, window, index);
      return shown === window && window === extra && window && !planWide(window) ? undefined : shown;
    });
    const key = selected ? '' : ` data-lcd-key="${index}"`;
    return `<div role="row" class="${readingClass}${usage ? ' te-quota-home-row' : ''}"${key}>${key ? '<i class="te-home-tick" data-role="quota-home-tick" aria-hidden="true"></i>' : ''}${summary}
        ${row.consent ? `<button type="button" class="te-consent-link"
          data-act="consent-review:${html(row.row.id)}">${c.text('consentHint')}
          ${consentLocationsHTML(c, row.row.id)}</button>` :
        payg ? (usage ? payg.map((cell, index) => `<div class="${index === 2 ? 'te-home-usage-value' : 'te-home-quota-cell'}" role="cell"${index === 2 ? ' data-role="quota-home-usage"' : ''}>${cell}</div>`).join('') : payg.join('')) :
        slots.map((window, index) => `<div class="te-home-quota-cell" role="cell">${index === 0 && lostReading(row) ? neverReadMark() : value(c, window, row, now, cellLabel(window, index), window === tightest, '', index === 1 || (!!slots[1] && slots[1].remaining !== null))}</div>`).join('') +
          (extra ? `<div class="te-home-usage-value" role="cell">${value(c, extra, row, now, true, !tightest || !slots.includes(tightest), '', true)}</div>` :
            usage?.column(row) ?? '')}</div>`;
  }).join('');
  return { top };
}

export function quotaRowsHTML(c: TE, selected: QuotaRow | undefined, visible: readonly QuotaRow[], now: number, currentDay: boolean, countedAt = NaN) {
  return quotaRows(c, selected, visible, now, currentDay, countedAt).top;
}

function quotaPosition(c: TE, total: number, lead: string, time: string, reading: boolean, failed: boolean) {
  const label = lead + time;
  const range = (first: number) => `${first}–${first + rowsInView - 1} / ${total}`;
  // Keep the plan and range together as one right-aligned title, outside the column headings.
  const suffix = (first: number) => (label ? ' · ' : '') + range(first);
  // The screen restores scrollTop synchronously after replacing the title and list.
  queueMicrotask(() => {
    const list = c.top.querySelector<HTMLElement>('[data-role=quota-home-window-scroll]');
    const position = c.top.querySelector<HTMLElement>('[data-role=te-quota-position]');
    if (!list || !position || list.onscroll) return;
    const last = total - rowsInView + 1;
    const fits = (text: string) => {
      position.textContent = text;
      return position.scrollWidth <= position.clientWidth;
    };
    // Keep the meaning of the last good reading with its time. Only a title too narrow
    // for even the short wording falls back to the time and range alone.
    const lastOk = failed && time ? ' · ' + teQuotaWords[c.appearance.locale].lastOk : '';
    const keepLastOk = lastOk && fits('…' + lastOk + time + suffix(last));
    const widest = (keepLastOk ? lastOk : lead && time ? ' ' : '') + time + suffix(last);
    const fitted = fitName(keepLastOk ? c.text('cannotRead') : lead.trimEnd(), widest, fits);
    const prefix = fitted.slice(0, -suffix(last).length);
    const update = () => {
      const height = list.querySelector<HTMLElement>('[role=row]')?.offsetHeight;
      if (!height) return;
      const first = Math.max(1, Math.min(last, Math.round(list.scrollTop / height) + 1));
      position.textContent = prefix + suffix(first);
    };
    list.onscroll = update;
    update();
  });
  return `<small class="te-home-plan" data-role="te-quota-position" title="${html(label)}"${reading ? ' role="status"' : ''}>${html(label + suffix(1))}</small>`;
}

export function createQuotaPage(): TEPage {
  return {
    id: 'quota',
    render(c, v) {
      const selected = v.selected;
      const reading = !!(selected && c.readingIndicator);
      const failed = !!(selected && !reading && (selected.failed || keptAfterFailure(selected)));
      const status = selected && !reading ? observation(c, selected, v.now) : undefined;
      const time = status?.time ?? '';
      const lead = reading ? teEdgeWords[c.appearance.locale].busy :
        status?.lead || (!time && selected ? quotaPlan(c, selected, v.now) : '');
      const label = lead + time;
      const counted = countedDay(v.model?.data.calculatedOn);
      const rows = () => quotaRows(c, v.selected, v.visible, v.now, sameLocalDay(new Date(v.now), new Date(counted)), counted);
      const detail = selected && c.screenPage === 0 ? rows() : undefined;
      const total = detail?.total ?? 0;
      return {
        labels: v.rows.length > 0 && !v.selected && !v.firstRun && !v.focusedTool ?
          `<div class="te-column-labels te-quota-home-labels"><span></span><small>${columnRead(v.visible, 0, columnCells) ? c.text('fiveHours') : ''}</small><small>${teLongColumn[v.appearance.locale][longColumn(v.visible, columnCells)]}</small>
            <small data-role="quota-home-usage-header">${tePageNames[v.appearance.locale][1]} · ${teRangeNames[v.appearance.locale][c.tapeHome ?? v.range]}</small></div>` : '',
        header: total > rowsInView ? () => quotaPosition(c, total, lead, time, reading, failed) :
          reading ? () => `<small class="te-home-plan" role="status">${html(label)}</small>` :
          label ? () => nameHTML(label, 'small', 'te-home-plan') : undefined,
        get top() { return (detail ?? rows()).top; },
        get lower() { return conclusions(c, v.selected, [...v.visible], v.now, v.firstRun); },
      };
    },
  };
}
