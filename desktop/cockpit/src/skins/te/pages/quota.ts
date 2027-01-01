// SPDX-License-Identifier: MIT
import { summaryReadersOff } from '../../../../generated/catalogue.js';
import { leadName, leadRow, nameHTML } from '../label.js';
import { dayOffset } from '../../../calendar-time.js';
import { moneyText } from '../../../prototype-data-adapter.js';
import { teCommonWords, tePageNames, teRangeNames } from '../../../strings/te/common.js';
import { confirmedReset, tapeConclusion } from '../../../display/events.js';
import { teEdgeWords, teExpiryText, teForecastLead, teForecastWindow, teGapSpan, teGlanceConclusion, teGlanceWords, teHomeQuotaWords, teLongColumn, teMCPRemaining, teMomentWords, teOverageReset, tePayAsYouGo, teQuotaWords, teReserveText, teResetText, teReturnWindow, teRunsOutAt, teShortReserveText, teTapeLegend, teTapeWords, teWindowPeriod, teWindowWord, teQuotaNoun, teSelectedQuotaHeading, teSpelledDuration } from '../../../strings/te/quota.js';
import { expiredHeading, expiredStatus, isTapeEstimate, tapeEventMark } from '../quota-events.js';
import { compare } from '../overlays/comparison.js';
import { consentLocationsHTML, consentPanel } from '../overlays/consent.js';
import { pagesFor } from '../../../display/pages.js';
import { unread } from '../overlays/empty.js';
import { bar, keptAfterFailure, observe, percent, rowBrand } from '../page.js';
import type { TEPage } from '../page.js';
import { quotaHeading, quotaTitleForms } from './quota-lines.js';
import { columnCells, columnRead, displayedWindow, lapsesAt, longColumn, monthlyQuota, PAGE_SIZE, planWide } from '../quota.js';
import { availableAt, detailWindows, gapCoverage, gapStart, meteredAt, overviewSlots } from '../../../display/quota-preview.js';
export { gapStart } from '../../../display/quota-preview.js';
import { sharedKeySuffix } from '../quota-events.js';
import { renderHomeUsage } from '../quota-home-usage.js';
import type { QuotaRow, QuotaWindow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html, projectedRemaining, readEmpty, tapeEventTime, tapeHTML, tapeNoteText, type Moment, type MomentFact } from '../tape.js';
import { countdownOffset, plateOffset, previewStamp, readingOffset, tapeEventList, tapeView } from '../tape-input.js';
import { canPush } from '../tape-push.js';
import { sameLocalDay } from '../../../display/usage.js';

/** A sentence's first letter; Chinese has no capitals. */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A labelled window's line (#1849): the time is always written whole and only the label is cut; the title carries the full sentence. */
function labelReset(c: TE, label: string, time: string, reset: string, waiting: string, depleted: boolean) {
  const verb = !!c.tapeOffset;
  const full = label + ' · ' + teResetText(c.appearance.locale, reset, depleted, verb);
  const forms = reset === waiting ? '' :
    ` data-spelled="${html(time)}" data-compact="${html(teResetText(c.appearance.locale, waiting, verb && depleted, verb))}"`;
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
  // #3229: only the number follows the basis. The bar shows quota left and the tick shows time left.
  const amount = c.showUsed ? 100 - remaining : remaining;
  // #4311: a row the line only calls likely used up says so in the line's own words, under either basis.
  const likely = !window.full && remaining === 0 && !readEmpty(window);
  // A window the engine calls full may run over (AUD-07), so it is never written as used up.
  const number = likely ? capital(teMomentWords[c.appearance.locale].expectedShort('')) :
    !window.full && !c.showUsed && remaining === 0 ? c.text('used') : String(Math.round(amount));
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
  // #4237: at a chosen moment each remaining time has its verb, and a used-up window says it under any label.
  const verb = !!c.tapeOffset;
  const sentence = overage && (reset || failedDetail) ? teOverageReset(c.appearance.locale, reset, narrow, verb) :
    !reset ? '' :
    teResetText(c.appearance.locale, reset, remaining === 0 && (verb || !showLabel), verb);
  const description = monthPrefix ? sentence.replace(/^(In|Resets) /, word => word.toLowerCase()) : sentence;
  const words = teQuotaWords[c.appearance.locale];
  const unknownWords = monthPrefix ? words.unknownAfterLabel : words.unknownReset;
  // Beside a window label the longer sentence cuts the label, so that line keeps the shorter words.
  const besideLabel = monthPrefix ? words.unknownAfterLabel : words.unknownBesideLabel;
  // A line in a narrow column says itself in full on pointing.
  const whole = (text: string) => narrow ? ` title="${html(text)}"` : '';
  const joined = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  // #4237: with its verb the billed line can outgrow a narrow column. Then the verb goes and the words at rest stay: the
  // row reads 0%, so it keeps saying that it is billed and not blocked.
  const atRest = () => !narrow || !verb || !reset ? '' :
    ` data-whole="${html(joined(label, description))}" data-bare="${html(joined(label, teOverageReset(c.appearance.locale, reset, true)))}"`;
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
  const basis = c.showUsed && unit ? words.usedPercent : '';
  const gap = !c.tapeOffset && gapStart(window, row, now) !== null;
  const recoveredOverage = !row.stale && window.full && window.remaining === 0 && remaining === 100;
  const reading = `<b${unit ? '' : ' class="te-used-up"'}><span data-role="reading-number">${html(number)}<sup>${unit}</sup></span></b>`;
  const readingButton = gap ? `<button type="button" class="te-gap-reading" data-act="quota-gap"
    data-gap-row="${html(row.id)}" data-gap-window="${html(window.wire.id)}"
    aria-label="${html(teEdgeWords[c.appearance.locale].inspect + ' · ' + c.local(row.row.name) + ' · ' + c.local(window.wire.label) + ' · ' + number + unit + (basis ? ' ' + basis : ''))}"
    aria-pressed="${c.gap?.row === row.id && c.gap.window === window.wire.id}">${reading}</button>` : reading;
  return `<span class="te-value${(emphasized || recoveredOverage) && !stale ? '' : ' te-secondary'}${keptWindow ? ' te-muted' : ''}" data-role="quota-value" data-reading="${html(row.id + ':' + window.wire.id)}"
      ${!stale && !row.failed ? `data-reading-value="${Math.round(amount)}" ${unit ? 'data-reading-unit="%"' : ''}` : ''}
      data-remaining="${remaining}" data-reset="${window.reset}" data-reading-owner="${html(row.id)}">
      <span class="te-reading-clip">${readingButton}${basis ? `<span class="te-used-percent">${html(basis)}</span>` : ''}${compactWindow ? `<small class="te-window-name" title="${html(compactWindow)}">${html(compactWindow)}</small>` : ''}
      ${window.runOut && !c.tapeOffset ? '<i class="te-badge te-warning">!</i>' : ''}</span>
      ${bar(remaining, 12, needle)}
      ${failedDetail ? (overage ? `<small class="te-overage-reset">${html(description)}</small>` : '') :
        keptWindow ? `<small class="te-kept-line"${whole(keptLine)}>${html(keptLine)}</small>` :
        expiry < Infinity ? `<small>${label ? html(label) + ' · ' : ''}<span>${html(teExpiryText(c.appearance.locale, c.since((lapsesAt(window) - now - countdownOffset(c, now)) / 60_000)))}</span></small>` :
        unknownReset ? (label ? `<small class="te-label-reset" title="${html(joined(label, besideLabel))}"><span class="te-label-name">${html(label)}</span><span class="te-label-time"> · <span>${besideLabel}</span></span></small>` :
          `<small${whole(joined(label, unknownWords))}>${label ? html(label) + ' · ' : ''}<span>${unknownWords}</span></small>`) :
        label && description && !overage ? labelReset(c, label, description, reset, waiting, remaining === 0) :
        label || description ? `<small${overage ? ` class="te-overage-reset"${!narrow ? '' : ` title="${html(teOverageReset(c.appearance.locale, reset, false, verb))}"${atRest()}`}` : ''}>${html(joined(label, description))}</small>` : ''}</span>`;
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
  // #4311: only a window read as empty is waited for; one that is only forecast to be empty says so in its number.
  if (remaining === 0) return readEmpty(window) ? words.waitForReset : '';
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
const previewAt = (c: TE, now: number) => c.tapeOffset ? now + readingOffset(c, now) : null;

export function payAsYouGo(c: TE, row: QuotaRow, now: number) {
  return meteredAt(row, now, previewAt(c, now));
}
/** A name in the availability line, marked（按量）when it is billed per use. */
export function availableName(c: TE, row: QuotaRow, now: number) {
  const name = c.local(row.row.name);
  return payAsYouGo(c, row, now) ? tePayAsYouGo(c.appearance.locale, name) : name;
}

export function availableRows(c: TE, now: number) {
  return availableAt(c.rows, now, previewAt(c, now));
}

/** The gap page's second line (TS §13): the first line that holds. Facts only; it never says which one to use first (D756). */
function gapCover(c: TE, row: QuotaRow, window: QuotaWindow, start: number, now: number) {
  const words = teEdgeWords[c.appearance.locale];
  const { ordered, unknown } = gapCoverage(c.rows, row, window, start, now, previewAt(c, now));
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
      ${tapeHTML(pagesFor(c.model).tape, visible, selected, now, c.range, c.appearance.locale, c.local, { row, window })}</section>`;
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
  const summary = pagesFor(c.model).summary;
  const { locale } = c.appearance;
  if (summary?.state === 'readers_off') return summary.sentence(locale) ?? c.local(summary.text);
  return c.readersOff ? summaryReadersOff(locale) : undefined;
}

/** #4237: the fact of a chosen moment that is no event: used up, else expected to have run out, else peak hours; a limit
 *  of the whole plan before one of a single model. The strip wrote the facts down from its own bands. An overflowing line
 *  takes `compact`, then `tight`, which still says the time of a used-up or expected line. A plan-wide window's name is
 *  left out of both. A model's own (`model`) stays in every form, or the line would say the whole subscription is used up.
 *  A peak keeps its hours while the other parts can make them room (`hourless` without them). The order in which the parts
 *  of the line go is fitQuotaConclusion's. */
function momentLine(c: TE, facts: readonly MomentFact[], selected: QuotaRow | undefined, now: number) {
  const rank = ({ kind, window }: MomentFact) => kind === 'peak' ? 4 : (planWide(window!) ? 0 : 2) + (kind === 'used' ? 0 : 1);
  // One subscription's lanes are its windows: of two alike, the later reset. All keeps the strip's order.
  const [fact] = [...facts].sort((a, b) => rank(a) - rank(b) || (selected && a.window && b.window ? b.window.reset - a.window.reset : 0));
  if (!fact) return undefined;
  const locale = c.appearance.locale, words = teMomentWords[locale], { window } = fact;
  const said = (line: string) => selected && locale === 'en' ? capital(line) : line;
  if (fact.kind === 'peak') {
    const tentative = fact.tentative ? teTapeLegend[locale].peakHatchTentative.all : '';
    const peak = (hours: string) => said(words.peak(hours) + tentative);
    // #4311: in All a tentative peak short of room says it shorter, so that more of the subscription's name stays.
    const short = (hours: string) => !selected && fact.tentative ? words.peakShort(hours) + tentative : peak(hours);
    return { row: fact.row, estimate: false, full: peak(fact.hours ?? ''), compact: short(fact.hours ?? ''), tight: '', model: '',
      hourless: short('') };
  }
  const model = window && !planWide(window) ? c.local(window.wire.label) : '';
  const name = model || (window ? teForecastWindow(locale, window.wire) : '');
  const reset = window && window.reset > now ? tapeEventTime(locale, window.reset, now).text : '';
  const full = words[fact.kind](name, reset);
  const short = words[fact.kind === 'used' ? 'usedShort' : 'expectedShort'](reset);
  return { row: fact.row, estimate: fact.kind === 'expected', full: said(full), compact: said(model ? full : words[fact.kind]('', reset)),
    tight: said(model ? model + ' ' + short : short), model: said(model), hourless: '' };
}

/** The window a return of quota is about: its own, else, for a return the engine names no window for, the plan's window that
 *  resets then, the one read as empty and then the longest first. */
function returning(event: { row: QuotaRow; at: number; window?: QuotaWindow }) {
  return event.window ?? event.row.windows
    .filter(window => planWide(window) && !window.stale && window.remaining !== null && window.reset === event.at)
    .sort((a, b) => Number(readEmpty(b)) - Number(readEmpty(a)) || (b.wire.durationSeconds ?? 0) - (a.wire.durationSeconds ?? 0))[0];
}

export function conclusions(c: TE, selected: QuotaRow | undefined, visible: QuotaRow[], now: number, waiting: boolean) {
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.preview && key && !c.holdingDial) return compare(c, key);
  if (selected?.consent || waiting || c.scope.startsWith('consent:')) return consentPanel(c);
  // #2592: a kept reading after a failed read says why under its grey numbers, and offers the retry, like a failed one.
  if (selected && (selected.failed || keptAfterFailure(selected))) return unread(c, selected, now);
  const readersOff = readersOffMessage(c);
  if (readersOff) return `<h2>${html(readersOff)}</h2><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  const hidden = !c.rows.length && pagesFor(c.model).hidden(c.detected);
  const hiddenBlock = (role: string, title: string, note: string) => `<h2 data-role="${role}">${title}</h2><p class="te-muted">${note}</p><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  if (hidden === 'all') return hiddenBlock('te-all-hidden', teEdgeWords[c.appearance.locale].allHidden, teEdgeWords[c.appearance.locale].allHiddenNote);
  // macrevb-1785-1: nothing to show while the host says the engine is busy (a restart after a crash, a slow first read):
  // a quiet waiting line, not the empty "no subscriptions" state. The host decides busy; this only displays it.
  if (!c.rows.length && c.engineBusy) return `<h2 data-role="te-engine-busy">${teEdgeWords[c.appearance.locale].busy}</h2><p class="te-muted">${teEdgeWords[c.appearance.locale].busyNote}</p>`;
  if (hidden) return hiddenBlock('te-some-hidden', teEdgeWords[c.appearance.locale].noQuota, teEdgeWords[c.appearance.locale].someHiddenNote);
  if (!c.rows.length && pagesFor(c.model).connected()) return `<h2 data-role="te-no-quota">${teEdgeWords[c.appearance.locale].noQuota}</h2><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  // Quota, Usage and Where draw the shared empty state in the upper glass; Models keeps this block under its bare title.
  if (!c.rows.length) return c.screenPage !== 3 ? '' : `<h2>${teEdgeWords[c.appearance.locale].noSubscriptions}</h2><p class="te-muted">${teEdgeWords[c.appearance.locale].empty}</p><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  const gap = c.gap && !c.tapeOffset ? gapDetails(c, now, visible, selected) : '';
  if (gap) return gap;
  const { next, unreadable, old, headline, notice, named, event: upcoming, unavailable } =
    tapeConclusion(tapeEventList(c), c.rows, selected, now, c.tapeOffset);
  const locale = c.appearance.locale, words = teQuotaWords[locale], events = teGlanceConclusion[locale];
  const reset = !c.tapeOffset && !unreadable && !notice && !headline && (!upcoming || upcoming.kind === 'reset')
    ? confirmedReset(pagesFor(c.model).tape, selected ? [selected] : c.rows, now) : undefined;
  const event = reset ? undefined : upcoming;
  const noticeHeading = notice && (named ? expiredHeading(c, old) : c.local(selected ? teSelectedQuotaHeading(notice.heading) : notice.heading));
  const fallback = noticeHeading ?? (unreadable ? words.unreadNow : headline ? c.local(headline.text) :
    unavailable ? events.unavailable :
      events.none(teRangeNames[locale][c.range], c.range === 'today'));
  const eventName = reset ? c.local(reset.row.row.name) : event && c.local(event.row.row.name);
  const bank = event ? Math.floor(c.rows.indexOf(event.row) / PAGE_SIZE) : 0;
  const pageNote = !selected && bank !== c.page ? events.page(bank + 1) : '';
  // Spec section 5: in the preview the time is on the plate, so the event text carries none.
  // #2086: the Deck conclusion line writes the Chinese weekday as one character; row notes and Glance keep two.
  const when = (week = false) => c.tapeOffset ? '' : tapeEventTime(locale, event!.at, now, week, event!.dateOnly).text;
  // #3050: with one subscription selected no name leads the line, so an English event starts it with a capital.
  // #3192: a forecast opens with what it assumes, so that sentence starts there and keeps its lower case.
  const pace = event?.kind === 'forecast' ? teForecastLead[locale] : '';
  const lead = (text: string) => selected && !pace && !c.tapeOffset && locale === 'en' ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  // #4237: in the preview, English says "resets" for a return of quota too. #4311: and the line names the window that returns,
  // without it (the short form) when the line overflows.
  const chosen = c.tapeOffset && (event?.kind === 'restore' || event?.kind === 'overage') ? teMomentWords[locale] : undefined;
  const back = chosen && returning(event!);
  const returned = back ? teReturnWindow(locale, back.wire, !selected) : '';
  const eventText = event && (() => {
    const time = when(event.kind === 'forecast');
    const window = event.window ? (event.kind === 'forecast' ? teForecastWindow : teWindowWord)(locale, event.window.wire) : '';
    const detail = event.kind === 'forecast' || event.kind === 'reset' ? events[event.kind](window, time) :
      chosen && (event.kind === 'restore' || event.kind === 'overage') ? chosen[event.kind](returned) : events[event.kind](time);
    return lead(detail + pageNote);
  })();
  // Spec section 5: the shorter form leaves out the window name, or an announced reset's "(unconfirmed)";
  // fitQuotaConclusion takes it when the line overflows.
  const compact = event?.kind === 'forecast' ? events.forecast('', when(true)) :
    event?.kind === 'reset' && event.window ? events.reset('', when()) + pageNote :
    event?.kind === 'restore' && returned ? chosen!.restore('') + pageNote :
    event?.kind === 'overage' ? (chosen ? chosen.overageShort('') : events.overageShort(when())) + pageNote :
    event?.kind === 'announced' ? events.announcedShort(when()) + pageNote : '';
  // #2501: a billed quota's line has one more step, for when the short form would still cut the subscription's name.
  const tight = event?.kind === 'overage' ? (chosen ? chosen.overageTight() : events.overageTight(when())) + pageNote : '';
  // #2919: what the preview's announced line may still give up, in this order (fitQuotaConclusion). The title keeps all.
  const announced = event?.kind !== 'announced' ? '' : ' data-announced' + (c.tapeOffset ?
    ` data-unpaged="${html(events.announcedShort(''))}" data-brief="${html(events.announcedBrief)}"` : '');
  const eventHTML = event && eventText ? `<i class="te-tape-event-mark" data-mark="${tapeEventMark(event.kind)}" aria-hidden="true"></i>${
    pace ? `<small data-role="pace-lead">${html(pace)}</small>` : ''}${
    selected ? '' : `${leadName(nameHTML(eventName!, 'span', 'te-tape-event-name'), true)} `
  }<span${compact ? `${event.kind === 'forecast' ? ' data-role="deck-run-out"' : ''} data-compact="${html(lead(compact))}"${tight ? ` data-tight="${html(lead(tight))}"` : ''} title="${html(eventText)}"` : ''}${announced} data-estimate="${isTapeEstimate(event)}">${html(eventText)}</span>` : '';
  const stamp = previewStamp(c, now);
  // The strip is built before the line: at a chosen moment it writes down what its bands hold there (#4237).
  const moment: Moment | undefined = c.tapeOffset ? { at: now + c.tapeOffset, facts: [] } : undefined;
  const strip = c.model ? tapeHTML(pagesFor(c.model).tape, visible, selected, now, c.range, c.appearance.locale, c.local, undefined,
    { ...tapeView(c), members: c.rows, strip: true, plate: stamp, more: canPush(c), moment }) : '';
  // One fact ends the line: the event exactly there, else what holds there.
  const state = moment && !event ? momentLine(c, moment.facts, selected, now) : undefined;
  const preview = teCommonWords[locale].previewBadge.trimEnd();
  const factName = state ? c.local(state.row.row.name) : eventName;
  const factText = reset ? lead(events.confirmed(reset.at === null ? '' : tapeEventTime(locale, reset.at, now).text))
    : state ? state.full : eventText;
  const fullEvent = factText ? pace + [selected ? '' : factName, factText].filter(Boolean).join(' ') : '';
  const heading = stamp ? [preview + ' ' + stamp, fullEvent].filter(Boolean).join(' · ') : fullEvent || fallback;
  // The conclusion is one line (spec section 5, D756): an announced reset's reason or a notice's detail runs on at its end,
  // and beside an event the notice stays in the line's full text. Nothing is drawn below it, across the divider.
  const noticeDetail = notice?.detail ? c.local(notice.detail) : '';
  const noticeLine = stamp || !notice ? '' : [event ? noticeHeading : '', noticeDetail].filter(Boolean).join(' · ');
  const note = c.note ? tapeNoteText(locale, c.note, c.local) : '';
  const title = [heading, note || noticeLine].filter(Boolean).join(' · ');
  // #4237: a line with a fact can give up the plate's day, then the plate, which the title and the ruler say (fitQuotaConclusion).
  const clock = state ? ` data-whole="${html(stamp)}" data-clock="${html(c.shortTime(now + plateOffset(c)))}"` : '';
  const stampHTML = stamp ? `<span class="te-tape-preview"><span data-role="tape-preview-word">${preview}</span> <span class="te-tape-plate"${clock}>${html(stamp)}</span></span>` : '';
  // #2708: names that do not fit the line give way to their number (fitQuotaConclusion); the title keeps them.
  const headingHTML = named && heading === noticeHeading ?
    `<span data-compact="${html(events.expiredCount(old.length))}" title="${html(heading)}">${html(heading)}</span>` : html(heading);
  const stateHTML = state ? `${selected ? '' : `${leadName(nameHTML(factName!, 'span', 'te-tape-event-name'), true)} `}<span data-role="tape-state" data-compact="${
    html(state.compact)}" data-tight="${html(state.tight)}"${state.model ? ` data-model="${html(state.model)}"` : ''}${
    state.hourless ? ` data-hourless="${html(state.hourless)}"` : ''} title="${html(state.full)}" data-estimate="${state.estimate}">${html(state.full)}</span>` : '';
  // The event mark separates the plate from the linked name. Keep the space for the chevron on the preview line.
  const separator = state ? '<span data-role="tape-separator"> · </span>' : selected ? ' · ' : ' ';
  const fact = eventHTML || stateHTML;
  const factHTML = stamp ? stampHTML + (fact ? separator + fact : '') : eventHTML || headingHTML;
  const more = note ? `<span class="te-tape-note">${html(note)}</span>` : !stamp && !event && noticeDetail ? `<span>${html(noticeDetail)}</span>` : '';
  const lineHTML = factHTML + (more ? `<small class="te-conclusion-more"> · ${more}</small>` : '');
  const shape = note || stamp ? '' : event?.kind === 'forecast' ? ' te-run-out-conclusion' : more ? ' te-notice-conclusion' : '';
  const navigation = `<span class="te-tape-event-controls">
      ${stamp ? `<button type="button" class="te-tape-back" data-act="tape-now">${words.backToNow}</button>` : ''}
      <button type="button" data-act="tape-previous" aria-label="${words.previousEvent}"${stamp ? '' : ' disabled'}><i aria-hidden="true"></i></button>
      <button type="button" data-act="tape-next" aria-label="${words.nextEvent}"${next ? '' : ' disabled'}><i aria-hidden="true"></i></button></span>`;
  const member = state?.row ?? reset?.row ?? (eventText ? event?.row : undefined);
  const link = !selected && member ? leadRow('conclusion', member.id) + ' data-act="tape-member"' : '';
  // What a screen reader hears after the chosen time.
  const spoken = stamp && fullEvent ? ` data-fact="${html(fullEvent)}"` : '';
  return `<h2 class="te-quota-conclusion${shape}" title="${html(title)}"${link}${spoken}>${lineHTML}</h2>${navigation}` + strip;
}

type Reserve = QuotaRow['reserve'];

/** Q2, D943: a subscription that lost its last valid reading. The number place holds one inverted "?"; no "!", no bar, no time. */
const lostReading = (row: QuotaRow) => row.failed && !row.display.balance && row.windows.every(window => window.remaining === null);
const neverReadMark = () => '<span class="te-value te-secondary" data-role="never-read"><span class="te-reading-clip"><b><i class="te-badge" aria-hidden="true">?</i></b></span></span>';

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
  const rows = detailWindows(row).map(window => {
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

export function quotaRowsHTML(c: TE, selected: QuotaRow | undefined, visible: readonly QuotaRow[], now: number, currentDay: boolean, countedAt = NaN) {
  const usage = renderHomeUsage(c, currentDay, countedAt, now);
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
  return (selected ? [selected] : visible).map((row, index) => {
    const name = c.local(row.row.name) + sharedKeySuffix(c.rows, row, c.local);
    const plan = row.account?.plan.name ? c.local(row.account.plan.name) : '';
    const reserve = row.reserve;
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
        ${leadName(nameHTML(name, 'span', 'te-reading-name'), !selected && !row.consent)}
        ${statusHTML}</span></strong>`;
    const readingClass = 'te-reading' + (row.stale ? ' stale' : '');
    if (selected && lostReading(row)) return `<div class="te-reading" role="row">${summary}</div>`;
    if (selected && !row.consent) {
      if (!usage) return `<div class="${readingClass} te-window-list" role="rowgroup">
        <div role="row">${summary}</div>${row.windows.map(window => windowRow(c, window, row, now)).join('')}</div>`;
      const usageRows = usage.detailRows(row);
      const all = singleWindows(c, row, now, reserve), scrolls = all.length + usageRows.length > 4;
      // A list that scrolls is walked by keyboard, so each reading in it can take the focus.
      const windows = scrolls ? all.map((window, index) => window.replace('role="row"', `role="row" data-reading-row="window:${index}" tabindex="-1"`)) : all;
      return `<div class="te-home-single te-home-window-scroll${row.stale ? ' stale' : ''}" role="rowgroup"
        data-role="quota-home-window-scroll" data-scope="${html(row.id)}" aria-label="${html(teHomeQuotaWords[c.appearance.locale].windows)}"
        ${scrolls ? ' tabindex="0"' : ''}>${windows.join('')}${usageRows.join('')}</div>`;
    }
    const api = row.account?.kind === 'api' && !!row.account.credits;
    const payg = api ? [paygValue(moneyText(row.account?.credits ?? null, c.appearance.locale), c.text('walletBalance')),
      '<span class="te-missing"></span>',
      `<span class="te-value te-payg-value te-payg-copy"><span class="te-reading-clip"><b>${c.text('payAsYouGo')}</b></span><small>${c.text('noReset')}</small></span>`] : null;
    const { slots, extra, tightest } = overviewSlots(row, now, now + readingOffset(c, now), !!usage && !api);
    const key = selected ? '' : ` data-lcd-key="${index}"${row.consent ? '' : leadRow(row.id, row.id)}`;
    return `<div role="row" class="${readingClass}${usage ? ' te-quota-home-row' : ''}"${key}>${key ? '<i class="te-home-tick" data-role="quota-home-tick" aria-hidden="true"></i>' : ''}${summary}
        ${row.consent ? `<button type="button" class="te-consent-link"
          data-act="consent-review:${html(row.row.id)}">${c.text('consentHint')}
          ${consentLocationsHTML(c, row.row.id)}</button>` :
        payg ? (usage ? payg.map((cell, index) => `<div class="${index === 2 ? 'te-home-usage-value' : 'te-home-quota-cell'}" role="cell"${index === 2 ? ' data-role="quota-home-usage"' : ''}>${cell}</div>`).join('') : payg.join('')) :
        slots.map((window, index) => `<div class="te-home-quota-cell" role="cell">${index === 0 && lostReading(row) ? neverReadMark() : value(c, window, row, now, cellLabel(window, index), window === tightest, '', index === 1 || (!!slots[1] && slots[1].remaining !== null))}</div>`).join('') +
          (extra ? `<div class="te-home-usage-value" role="cell">${value(c, extra, row, now, true, !tightest || !slots.includes(tightest), '', true)}</div>` :
            usage?.column(row) ?? '')}</div>`;
  }).join('');
}

export function createQuotaPage(): TEPage {
  return {
    id: 'quota',
    render(c, v) {
      const selected = v.selected;
      const plan = selected ? quotaPlan(c, selected, v.now) : '';
      const reading = selected && c.readingIndicator ?
        `<small class="te-home-plan" role="status">${teEdgeWords[c.appearance.locale].busy}</small>` : '';
      return {
        get heading() { return quotaHeading(c, v); },
        titleForms: (heading, paged) => quotaTitleForms(c, v, heading, paged),
        labels: v.rows.length > 0 && !v.selected && !v.firstRun && !v.focusedTool ?
          `<div class="te-column-labels te-quota-home-labels"><span></span><small>${columnRead(v.visible, 0, columnCells) ? c.text('fiveHours') : ''}</small><small>${teLongColumn[v.appearance.locale][longColumn(v.visible, columnCells)]}</small>
            <small data-role="quota-home-usage-header">${tePageNames[v.appearance.locale][1]} · ${teRangeNames[v.appearance.locale][c.tapeHome ?? v.range]}</small></div>` : '',
        header: reading || plan ? () => reading || nameHTML(plan, 'small', 'te-home-plan') : undefined,
        get top() { const counted = pagesFor(v.model).deliveredAt; return quotaRowsHTML(c, v.selected, v.visible, v.now, sameLocalDay(new Date(v.now), new Date(counted)), counted); },
        get lower() { return conclusions(c, v.selected, [...v.visible], v.now, v.firstRun); },
      };
    },
  };
}
