// SPDX-License-Identifier: MIT
import { teEdgeWords, teEventMonthDay, teGlanceConclusion, teTapeWeekdayWidth, teTapeWords, teTapeLegend, teShortWindow } from '../../strings/te/quota.js';
import { teCopy, teRangeNames } from '../../strings/te/common.js';
import { escapeHTML, nameHTML } from './label.js';
import { HOUR, effectiveReset, noticesFor, tapeFacts, tapeSpan, unavailable, type TapeInputs, type TapeLabel } from '../../display/events.js';
import { dayOffset } from '../../calendar-time.js';
import type { CockpitRange } from '../../range.js';
import { providerCatalogue } from '../../../generated/providers.js';
import { calendarToday } from '../../../generated/catalogue.js';
import { lapsesAt, lastReadFailed, planWide, returnsWithinQuota, type QuotaRow, type QuotaWindow } from './quota.js';
import { sharedKeySuffix } from './quota-events.js';

export { HOUR, nextUnblockedReset, projectedRemaining, tapeSpan } from '../../display/events.js';
const DAY = 24 * HOUR;
const zcodeRowID = providerCatalogue.providers.find(provider =>
  provider.routeIds.some(route => route === 'zai.manual_key'))?.id;

/** Spec section 4, the preview plate: today the time alone, within six days its weekday, further out the date. */
export function tapePlateTime(locale: 'en' | 'zh-CN', at: number, now: number, clock: string) {
  const date = new Date(at), days = dayOffset(now, at);
  if (days === 0) return clock;
  return (days <= 6 ? date.toLocaleDateString(locale, { weekday: 'short' }) : teEventMonthDay[locale](date)) + ' ' + clock;
}

/** D759: round forecasts down. */
export function tapeEventTime(locale: 'en' | 'zh-CN', at: number, now: number, estimated = false, dateOnly = false, weekday: 'short' | 'narrow' = 'short') {
  if (estimated) at = Math.floor(at / (HOUR / 4)) * (HOUR / 4);
  const date = new Date(at);
  const clock = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const days = dayOffset(now, at);
  if (days === 0 && !dateOnly) return { text: clock, dated: false };
  // #4288: a date of today is not named by its weekday, which the seventh day ahead bears too.
  const day = days === 0 ? calendarToday(locale) : Math.abs(days) <= 6 ? date.toLocaleDateString(locale, { weekday }) :
    teEventMonthDay[locale](date);
  // #2702: a date-only announcement has a day and no clock (its midnight is only a place on the band).
  if (dateOnly) return { text: day, dated: true };
  return { text: day + ' ' + clock, dated: true };
}

/** What an announced reset mark's note says, free of the display language, so a held note is worded when painted (CKP-10). */
export interface TapeNote { label: TapeLabel; source: 'tapeObserved' | 'tapeOfficial' | 'tapePublication'; url?: string }

export function tapeNoteText(locale: 'en' | 'zh-CN', note: TapeNote, local: (name: TapeLabel) => string): string {
  const words = teTapeWords[locale];
  return [local(note.label), words.tapeReset, words[note.source], note.url].filter(Boolean).join(' · ');
}

export const tapeStep = (range: CockpitRange) => range === 'today' ? HOUR : range === '7d' ? 3 * HOUR : DAY;
/** The peak line's room under the lanes, and an upper bound of a text's width there (500 11 pt DM Sans), both in pt. */
const PEAK_LINE = 330;
const peakLineWidth = (text: string) => [...text].reduce((width, char) => width + (char > '\u2e80' ? 11 : ' ,:1'.includes(char) ? 3.7 : 7.6), 0);
/** #4237: what a lane's band holds at one moment. */
export interface MomentFact { kind: 'used' | 'expected' | 'peak'; row: QuotaRow; window?: QuotaWindow; hours?: string; tentative?: boolean }
/** A chosen moment. The strip writes down its facts as it builds the bands, so the line under the time and the strip agree. */
export interface Moment { at: number; facts: MomentFact[] }
/** The time the band shows, and the range whose labels are leaving while the scale changes. */
export interface TapeView { span: number; before?: CockpitRange; strip?: boolean; plate?: string; more?: boolean; moment?: Moment; members?: readonly QuotaRow[] }
export { escapeHTML } from './label.js';

// D24 laneSub0 and blockWin: the recovery markers follow the weekly window, unless
// another plan-wide window is already exhausted or is forecast to run out first.
function monthMarkerWindow(windows: QuotaWindow[], now: number): QuotaWindow | undefined {
  const known = windows.filter(window => window.remaining !== null);
  const exhausted = known.filter(window => !window.full && window.remaining === 0)
    .sort((a, b) => recovery(b, now) - recovery(a, now))[0];
  const tight = known.filter(window => !window.full && window.runOut !== null)
    .sort((a, b) => a.runOut! - b.runOut!)[0];
  return exhausted ?? tight ?? known.find(window => window.wire.role === 'weekly') ??
    known.sort((a, b) => a.remaining! - b.remaining!)[0];
}

const recovery = (window: QuotaWindow, now: number) => window.reset > now ? window.reset : Infinity;

type BandKind = 'available' | 'metered' | 'empty-rail' | 'forecast';

/** A band holds its start; the last one of the strip holds the strip's end too. */
const holds = (at: number, from: number, to: number, end: number) => from <= at && (at < to || at === to && to === end);

/** #4311: the one certainty of the line and the rows at a chosen moment. A window read as empty is used up; one whose reading
 *  still has quota and is only forecast to be empty by then is likely used up. */
export const readEmpty = (window: QuotaWindow) => window.remaining === 0;

/** The window behind an unavailable band at `at`: an empty one before one that is only expected to run out, the later reset first. */
function blockedFact(row: QuotaRow, windows: QuotaWindow[], at: number, now: number, earlyReset = Infinity): MomentFact | undefined {
  const blocked = windows.filter(window => window.remaining !== null && unavailable(window, at, now, earlyReset));
  const spent = blocked.filter(readEmpty);
  const window = (spent.length ? spent : blocked).sort((a, b) => recovery(b, now) - recovery(a, now))[0];
  return window && { kind: spent.length ? 'used' : 'expected', row, window };
}

function bandKind(windows: QuotaWindow[], at: number, now: number, metered: boolean, api: boolean, earlyReset = Infinity): BandKind {
  if (metered) return 'metered';
  const blocked = windows.filter(window => window.remaining !== null && unavailable(window, at, now, earlyReset));
  if (blocked.length) return api || blocked.some(window => window.remaining === 0) ? 'empty-rail' : 'forecast';
  if (!windows.some(window => window.remaining !== null)) return api ? 'empty-rail' : 'forecast';
  return windows.some(window => window.full && window.remaining === 0 && at < effectiveReset(window, now, earlyReset))
    ? 'metered' : 'available';
}

// Where reset pins would overlap, the later reset takes the space.
function spacedPins(times: readonly number[], span: number) {
  const minimum = 4 * span / 338;
  return [...new Set(times)].sort((a, b) => a - b)
    .filter((time, index, all) => index + 1 === all.length || all[index + 1] - time >= minimum);
}

function peakOutages(windows: QuotaWindow[], now: number, end: number) {
  const outages = windows.filter(window => window.remaining !== null && !window.full).flatMap(window => {
    const from = window.remaining === 0 ? now : Math.max(now, window.runOut ?? end);
    const to = Math.min(end, recovery(window, now));
    return from < to ? [{ from, to }] : [];
  }).sort((a, b) => a.from - b.from);
  const merged: typeof outages = [];
  for (const outage of outages) {
    const last = merged.at(-1);
    if (last && outage.from <= last.to) last.to = Math.max(last.to, outage.to);
    else merged.push(outage);
  }
  return merged;
}

/** D24 laneWin and bandsL. Each range is in the prototype's 338 pt × 7 pt lane coordinates. */
function monthTrack(windows: QuotaWindow[], markerWindow: QuotaWindow | undefined, metered: boolean, now: number, end: number,
    earlyReset: number, hints: typeof teTapeLegend.en | typeof teTapeLegend['zh-CN'], label: string, resetTip: (at: number, measured: boolean) => string,
    tail: string) {
  const length = 338;
  const includedStarts: number[] = [];
  const spans: { from: number; to: number }[] = [];
  const x = (at: number) => +(Math.max(0, Math.min(1, (at - now) / (end - now))) * length).toFixed(1);
  const band = (from: number, through: number, kind: BandKind) => {
    if (kind === 'empty-rail' || kind === 'forecast') spans.push({ from, to: through });
    const a = x(from), b = x(through);
    if (b - a < .5) return '';
    if (kind === 'available' && from > now) includedStarts.push(from);
    const hint = escapeHTML(label + ' · ' + hints[kind] + tail);
    if (kind === 'available' || kind === 'metered') {
      return `<rect class="te-tape-${kind}" x="${a}" y="${kind === 'metered' ? 2 : 0}" width="${(b - a).toFixed(1)}"
        height="${kind === 'metered' ? 3 : 7}" data-tip="${hint}"/>`;
    }
    const inset = Math.min(.5, (b - a) / 4);
    return `<rect class="te-tape-unavailable" x="${+(a + inset).toFixed(1)}" y="3" width="${(b - a - 2 * inset).toFixed(1)}"
      height="1"${kind === 'forecast' ? ' stroke-dasharray="1 2" data-estimate="true"' : ''} pointer-events="all" data-tip="${hint}"/>`;
  };
  const mark = (at: number, measured: boolean) => `<line class="te-tape-reset" x1="${x(at)}" x2="${x(at)}" y1="8" y2="10.5"
      data-measured="${measured}" data-tip="${escapeHTML(resetTip(at, measured))}"${measured ? ` data-tape-event="${at}"` : ''}/>`;
  let bits = metered ? band(now, end, 'metered') : '';
  if (markerWindow && !metered) {
    // A one-time grant is usable until it lapses; no recovery follows.
    const until = Math.min(end, ...windows.map(lapsesAt));
    const changes = windows.flatMap(window => [effectiveReset(window, now, earlyReset), window.runOut ?? NaN])
      .filter(at => at > now && at < until).sort((a, b) => a - b);
    let from = now, kind = bandKind(windows, now, now, false, false, earlyReset);
    for (const at of changes) {
      const next = bandKind(windows, at, now, false, false, earlyReset);
      if (next === kind) continue;
      bits += band(from, at, kind);
      from = at;
      kind = next;
    }
    bits += band(from, until, kind);
    const reset = recovery(markerWindow, now);
    // An earlier announced reset replaces the measured one; the estimated cycles after it stay.
    const back = effectiveReset(markerWindow, now, earlyReset);
    const pins = reset === back && reset <= end ? [reset] : [];
    const period = (markerWindow.wire.durationSeconds ?? 0) * 1000;
    // Future markers are estimates for fixed cycles. A rolling window gives only its observed next reset.
    if (markerWindow.wire.resetMode === 'fixed' && period > 0 && (end - now) / period <= 12) {
      for (let at = reset + period; at < end; at += period) pins.push(at);
    }
    bits += spacedPins(pins, end - now).map(at => mark(at, at === reset)).join('');
  }
  const svg = `<svg class="te-month-track" viewBox="0 0 ${length} 7" preserveAspectRatio="none" aria-hidden="true">${bits}</svg>`;
  return { svg, includedStarts, unavailableSpans: spans };
}

// Drop the leading words a plan shares with the peers that start with its first word. Words end at a space
// outside brackets, so no cut falls inside a bracket or a Chinese name, and each lane keeps at least one word.
function shortPlan(plan: string, peers: string[]) {
  const first = (name: string) => name.split(/\s/)[0];
  const near = peers.filter(peer => first(peer) === first(plan));
  let tag = plan, depth = 0;
  if (!near.length) return tag;
  for (let at = 0; at < plan.length; at++) {
    if ('([（【'.includes(plan[at]!)) depth++;
    else if (')]）】'.includes(plan[at]!)) depth--;
    else if (!depth && /\s/.test(plan[at]!)) {
      if (!near.every(peer => peer.startsWith(plan.slice(0, at + 1)))) break;
      tag = plan.slice(at + 1);
    }
  }
  return tag;
}

// Two different plan names never give one tag: those that would keep their full names.
function planTag(plan: string, peers: string[]) {
  const all = [plan, ...peers], names = [...new Set(all)];
  const tags = new Map(names.map(name => [name, shortPlan(name, all.filter((_, at) => at !== all.indexOf(name)))]));
  const clashes = (name: string) => tags.get(name) !== name && names.some(other => other !== name && tags.get(other) === tags.get(name));
  for (let clash = names.find(clashes); clash !== undefined; clash = names.find(clashes)) tags.set(clash, clash);
  return tags.get(plan)!;
}

export function tapeHTML(source: TapeInputs, rows: QuotaRow[], selected: QuotaRow | undefined, now: number,
    range: CockpitRange, locale: 'en' | 'zh-CN', local: (name: TapeLabel) => string,
    gap?: { row: QuotaRow; window: QuotaWindow }, view: TapeView = { span: tapeSpan(range) }) {
  const review = (key: keyof typeof teTapeWords.en) => teTapeWords[locale][key];
  const span = view.span, end = now + span, month = range === '30d';
  const x = (at: number) => (Math.max(0, Math.min(1, (at - now) / span)) * 100).toFixed(3) + '%';
  const eventStamp = (at: number) => tapeEventTime(locale, at, now).text;
  const ticks = (range: CockpitRange, kind = '') => {
    const at = (time: number, text: string, edge = false) =>
      ({ time, markup: `<span data-role="tape-day"${kind}${edge ? ' data-tick-start' : ''} data-tape-left="${x(time)}">${escapeHTML(text)}</span>` });
    const clock = (time: number) => new Date(time).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    const weekday = (date: Date) => date.toLocaleDateString(locale, { weekday: teTapeWeekdayWidth[locale] });
    const rangeLabel = locale === 'en' && range === '30d' ? range : teRangeNames[locale][range];
    const labels = view.strip ? [at(now, rangeLabel, true)] : [at(now, range === 'today' ? clock(now) :
      range === '7d' ? review('sevenDays') : locale === 'en' ? '30d' : review('thirtyDays'), true)];
    const firstDay = new Date(now);
    firstDay.setHours(24, 0, 0, 0);
    if (range === 'today') {
      if (view.strip) labels.push(at(now, clock(now)));
      for (let time = now + 6 * HOUR; time < now + DAY; time += 6 * HOUR) {
        // Midnight is the day boundary; avoid printing a clock tick on top of it.
        if (Math.abs(time - firstDay.getTime()) >= HOUR) labels.push(at(time, clock(time)));
      }
      if (firstDay.getTime() < now + DAY) labels.push(at(firstDay.getTime(), weekday(firstDay)));
    } else {
      const weekly = range === '30d';
      if (weekly) firstDay.setDate(firstDay.getDate() + (8 - firstDay.getDay()) % 7);
      const last = now + tapeSpan(range);
      for (const date = firstDay; date.getTime() < last; date.setDate(date.getDate() + (weekly ? 7 : 1))) {
        labels.push(at(date.getTime(), weekly ? date.toLocaleDateString(locale, { month: '2-digit', day: '2-digit' }) : weekday(date)));
      }
    }
    return labels.filter(label => label.time === now || label.time < now + span * (1 - 14 / 338))
      .sort((a, b) => a.time - b.time).map(label => label.markup).join('');
  };
  const item = (kind: string, title: string, from: number, to?: number) =>
    `<span class="te-tape-${kind}" data-tip="${escapeHTML(title)}"${kind === 'peak' ? ` title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}"` : ''} data-tape-left="${x(from)}"${
      to === undefined ? (kind === 'reset' ? ` data-tape-event="${from}"` : '') :
        ` data-tape-right="${100 - parseFloat(x(to))}%"`}></span>`;
  const inputs = tapeFacts(source);
  // D943: also when the user need not act, so that Go's verdict is "old" and not "failed".
  const readFailed = (row: QuotaRow) => row.failed || row.stale && lastReadFailed(row.account);
  // #2988: a window with no value draws no strip beside ones that have one. After a failed read its lane says why.
  const valued = selected && readFailed(selected) ? [] : selected?.windows.filter(window => window.remaining !== null) ?? [];
  const drawable = valued.length ? valued : selected?.windows;
  const selectedWindows = drawable?.filter(window => !month || (window.wire.durationSeconds ?? Infinity) >= DAY / 1000);
  // `name` stays language-free for a held note (CKP-10).
  const lanes = (selected && selectedWindows ? selectedWindows.map(window => ({ row: selected, name: window.wire.label, windows: [window] })) :
    rows.map(row => ({ row, name: row.row.name, windows: row.windows.filter(planWide) })));
  if (month && selected && !selectedWindows?.length) lanes.push({ row: selected, name: selected.row.name, windows: [] });
  // #2710: what the strip says in text: rows whose peak rules are missing, and the hours of the hatching drawn.
  // A fourth lane takes the free line under the lanes. The line above the strip says both on pointing, whatever the number.
  const roomBelow = lanes.length < 4;
  const unknownPeaks = new Set<string>(), hatchedHours = new Set<string>();
  const laneNames = lanes.map(lane => local(lane.name));
  const hatchedStatus = new Set<boolean>();
  const clockTime = (at: string) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const sameDay = (from: string, to: string) => new Date(from).toDateString() === new Date(to).toDateString();
  const clockHours = (peak: { startsAt: string; endsAt?: string | null }) => clockTime(peak.startsAt) + '–' + (peak.endsAt ? clockTime(peak.endsAt) : '');
  // Hours alone are said only when they hold for every peak in view; otherwise each peak names its day.
  const inView = inputs.peaks.filter(peak => peak.rowId === selected?.row.id && Date.parse(peak.startsAt) < end &&
    (!peak.endsAt || Date.parse(peak.endsAt) > now));
  const sameHours = inView.every(peak => peak.endsAt && Date.parse(peak.endsAt) - Date.parse(peak.startsAt) < DAY &&
    clockHours(peak) === clockHours(inView[0]) && (inView.length > 1 || sameDay(peak.startsAt, peak.endsAt)));
  const onItsDay = (at: string) => {
    const { text, dated } = tapeEventTime(locale, Date.parse(at), now);
    return dated ? text : new Date(at).toLocaleDateString(locale, { weekday: 'short' }) + ' ' + text;
  };
  const peakHours = (peak: { startsAt: string; endsAt?: string | null }) => sameHours ? clockHours(peak) :
    !peak.endsAt ? teTapeLegend[locale].peakFrom(inView.length > 1 ? onItsDay(peak.startsAt) : tapeEventTime(locale, Date.parse(peak.startsAt), now).text) :
    onItsDay(peak.startsAt) + '–' + (sameDay(peak.startsAt, peak.endsAt) ? clockTime(peak.endsAt) : onItsDay(peak.endsAt));
  // The hours of one peak, beside a time that already says its day. An open one that started on another day names that day.
  const onePeakHours = (peak: { startsAt: string; endsAt?: string | null }) => !peak.endsAt ?
    teTapeLegend[locale].peakFrom(view.moment && sameDay(peak.startsAt, new Date(view.moment.at).toISOString()) ?
      clockTime(peak.startsAt) : onItsDay(peak.startsAt)) : Date.parse(peak.endsAt) - Date.parse(peak.startsAt) < DAY ?
    clockHours(peak) : onItsDay(peak.startsAt) + '–' + onItsDay(peak.endsAt);
  const html = lanes.map(({ row, name, windows: laneWindows }, index) => {
    // #2988: one pool's two periods share its name in the rows; their strips say the period too.
    const plain = laneNames[index]!, seconds = selected && selectedWindows ? laneWindows[0]?.wire.durationSeconds : null;
    const twins = !selected && row.account?.plan.name
      ? rows.filter(other => other !== row && other.row.id === row.row.id && other.account)
      : [];
    const plan = twins.length && row.account?.plan.name ? local(row.account.plan.name) : '';
    const suffix = selected ? '' : sharedKeySuffix(view.members ?? rows, row, local);
    const label = (plan ? plain + ' ' + plan : seconds && laneNames.filter(other => other === plain).length > 1 ? plain + ' ' + teShortWindow(locale, seconds) : plain) + suffix;
    const windows = laneWindows.filter(window => !window.stale);
    const usable = !row.failed && !row.consent && windows.some(window => window.remaining !== null);
    const rules = inputs.peaks.filter(peak => peak.rowId === row.row.id);
    const missingRules = row.row.id === zcodeRowID && row.account && !row.consent && !rules.length;
    // Appended to what the line above the strip shows on pointing at this lane.
    const unknown = missingRules ? ' · ' + teTapeLegend[locale].peakMissing : '';
    const metered = !row.failed && !row.consent && row.account?.kind === 'api' && row.display.payAsYouGo;
    const changes = month ? [] : [now, end, ...windows.flatMap(window => [window.reset, window.runOut ?? NaN, lapsesAt(window)])
      .filter(at => at > now && at < end)].sort((a, b) => a - b);
    const bands = changes.slice(0, -1).map((start, at) => {
      const stop = changes[at + 1];
      if (start === stop) return '';
      const apiBalance = row.account?.kind === 'api' ? row.account.credits?.balance : undefined;
      if (row.failed || row.consent || (!usable && !metered && typeof apiBalance !== 'number')) return '';
      if (row.stale || windows.some(window => start >= lapsesAt(window))) return '';
      const kind = bandKind(windows, start, now, metered, row.account?.kind === 'api');
      if (view.moment && (kind === 'empty-rail' || kind === 'forecast') && holds(view.moment.at, start, stop, end)) {
        const fact = blockedFact(row, windows, view.moment.at, now);
        if (fact) view.moment.facts.push(fact);
      }
      return item(kind, label + ' · ' + teTapeLegend[locale][kind] + unknown, start, stop);
    }).join('');
    const resetTimes = windows.filter(window => window.remaining !== null)
      .map(window => window.reset).filter(at => at > now && at < end);
    const resets = !month && usable ? spacedPins(resetTimes, span)
      .map(at => item('reset',
        label + ' · ' + (at === returnsWithinQuota(row, now) ?
          teGlanceConclusion[locale].overage(eventStamp(at)) : review('tapeRecovery') + ' ' + eventStamp(at)), at)).join('') : '';
    const outages = peakOutages(windows, now, end);
    const usablePeaks: { from: number; to: number }[] = [];
    let from = now;
    for (const outage of outages) {
      if (from < outage.from) usablePeaks.push({ from, to: outage.from });
      from = outage.to;
    }
    if (from < end) usablePeaks.push({ from, to: end });
    // #2837: a failed read keeps the lane of the value its row still shows. With no such value the lane says so.
    // Thirty days of a subscription with only shorter windows has one lane for all of them, so all of them count there.
    const shown = month && selected && !selectedWindows?.length ? row.windows : laneWindows;
    const lastValue = shown.some(window => window.remaining !== null) ||
      (row.account?.kind === 'api' && typeof row.account.credits?.balance === 'number');
    const failedRead = readFailed(row), unread = failedRead && !row.consent && !lastValue;
    const retained = !row.consent && (failedRead ? lastValue : row.stale || (!windows.length && laneWindows.some(window => window.stale)));
    // The approved design hatches today and seven days only: on thirty days a peak window is too narrow to read.
    // A peak is published, not read: the lane keeps it while it draws availability and on the grey band of an old or failed reading.
    const hatched = range !== '30d' && row.account && (retained || row.display.readingUsable && row.windows.some(window => window.remaining !== null));
    const peaks = !hatched ? '' :
      rules.flatMap(peak => {
        const start = Date.parse(peak.startsAt), finish = peak.endsAt ? Date.parse(peak.endsAt) : end;
        const hint = peak.status === 'tentative' ? teTapeLegend[locale].peakTentative : teTapeLegend[locale].peak;
        const drawn = usablePeaks.map(({ from, to }) => [Math.max(start, from), Math.min(finish, to)])
          .filter(([from, to]) => from < to);
        const hours = selected ? peakHours(peak) : '';
        if (drawn.length) {
          hatchedHours.add(hours);
          hatchedStatus.add(peak.status === 'tentative');
        }
        if (view.moment && drawn.some(([from, to]) => holds(view.moment!.at, from, to, end))) {
          view.moment.facts.push({ kind: 'peak', row, hours: onePeakHours(peak), tentative: peak.status === 'tentative' });
        }
        return drawn.map(([from, to]) => item('peak', label + ' · ' + hint + (selected ? ' · ' + hours : ''), from, to));
      }).join('');
    // A lane with data carries no text: missing rules are said by its accessible name, tooltip and the lines around the strip.
    if (missingRules) unknownPeaks.add(local(row.row.name) + unknown);
    const spoken = escapeHTML(missingRules ? label + ' · ' + teTapeLegend[locale].peakMissing : label);
    const notices = noticesFor(inputs, row, now, end);
    const monthlyWindow = month && row.display.readingUsable ?
      (selected ? windows.find(window => window.remaining !== null) : monthMarkerWindow(windows, now)) : undefined;
    const retainedResets = retained ? [...new Set(laneWindows.map(window => window.reset))]
      .filter(at => at > now && at < end).map(at =>
        item('retained-reset', label + ' · ' + review('tapeRecovery') + ' ' + eventStamp(at), at)).join('') : '';
    const earlyReset = monthlyWindow ? Math.min(...notices.filter(event => event.early).map(({ at }) => at)) : Infinity;
    const monthBands = month ? monthTrack(windows, monthlyWindow, metered && row.display.readingUsable, now, end, earlyReset, teTapeLegend[locale], label,
      (at, measured) => label + ' · ' + review(measured ? 'tapeRecovery' : 'tapeProjectedRecovery') + ' ' + eventStamp(at), unknown) : undefined;
    const showNotices = !selected || (month ? monthlyWindow?.wire.role === 'weekly' || monthlyWindow?.wire.role === 'monthly' : index === 0);
    const marks = showNotices ? notices.map(({ at, official, observed, dateOnly, confirmed }) => {
      const source = observed ? 'tapeObserved' : official ? 'tapeOfficial' : 'tapePublication';
      const stamp = tapeEventTime(locale, at, now, false, dateOnly).text;
      const detail = label + ' · ' + stamp + ' · ' + review('tapeReset') + ' · ' + review(source) + (official ? ' · ' + official : '');
      const diamond = month ? '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1l5 5-5 5-5-5z"/></svg>' : '';
      const below = view.strip && monthlyWindow?.wire.role === 'monthly' && monthBands?.includedStarts.includes(at);
      const note: TapeNote = { label: name, source, url: official };
      // Leave the now line and lane label clear of the rotated diamond without moving the event in time.
      const left = dateOnly && !confirmed && at === now ? '8px' : x(at);
      return `<button type="button" class="te-tape-announced" data-confirmed="${confirmed}" data-act="tape-note" data-tip="${escapeHTML(detail)}" data-note="${escapeHTML(JSON.stringify(note))}"
        aria-label="${escapeHTML(detail)}" data-tape-left="${left}" data-tape-event="${at}"${below ? ' data-below' : ''}>${diamond}</button>`;
    }).join('') : '';
    const gapBand = gap?.row === row && (!selected || windows.includes(gap.window)) ?
      item('gap', label + ' · ' + teEdgeWords[locale].gap, now, gap.window.reset) : '';
    const cannotRead = escapeHTML(teCopy[locale].cannotRead);
    // The Deck's published marks stay on a failed lane, as they did before it was retained.
    const track = unread ? `<span class="te-tape-unread" data-tip="${escapeHTML(label + ' · ')}${cannotRead}${escapeHTML(unknown)}">${cannotRead}</span>` :
      retained ? item('retained', label + ' · ' + review('tapeNoReading') + unknown, now, end) + peaks + retainedResets + (failedRead ? marks : '') :
      (monthBands?.svg ?? '') + bands + peaks + gapBand + resets + marks;
    if (view.moment && monthBands && !unread && !retained) {
      // #4237: a drawn stretch can join two windows' run-outs, so the window is the one that holds at the moment itself.
      const blocked = monthBands.unavailableSpans.some(({ from, to }) => holds(view.moment!.at, from, to, end));
      const fact = blocked ? blockedFact(row, windows, view.moment.at, now, earlyReset) : undefined;
      if (fact) view.moment.facts.push(fact);
    }
    const laneName = plan
      ? `<span class="te-name" data-tape-plan title="${escapeHTML(label)}"><span class="te-name">${escapeHTML(plain)}</span><span class="te-name"> ${escapeHTML(planTag(plan, twins.flatMap(other => other.account?.plan.name ? [local(other.account.plan.name)] : [])) + suffix)}</span></span>`
      : nameHTML(label);
    return `<div class="te-tape-lane" data-role="tape-lane" role="group" aria-label="${spoken}"${missingRules ? ` title="${spoken}" data-tip="${spoken}"` : ''}>${laneName}
      <div class="te-tape-track">${track}</div></div>`;
  }).join('');
  if (!html) return '';
  // One line, on the Deck's strip only. The hatching is explained where one subscription is shown.
  const peakNote = () => {
    const { peakHatch, peakHatchTentative, peakHoursDiffer, peakList } = teTapeLegend[locale];
    const tail = peakHatchTentative[!hatchedStatus.has(true) ? 'none' : hatchedStatus.has(false) ? 'some' : 'all'];
    const full = peakHatch([...hatchedHours].join(peakList)) + tail;
    // A cut line would lose hours and the word "tentative": a list that is too long gives way to one short sentence.
    return hatchedHours.size > 1 && peakLineWidth(full) > PEAK_LINE ? peakHatch(peakHoursDiffer) + tail : full;
  };
  const note = !view.strip || !roomBelow ? '' : [...unknownPeaks, ...(selected && hatchedHours.size ? [peakNote()] : [])].join(' · ');
  return `<div class="te-time" data-role="quota-tape" data-range="${range}"${view.strip ? ' data-strip' : ''} data-lanes="${lanes.length}" tabindex="0" role="group" aria-label="${review("tapeLabel")}">
    <div class="te-tape-days">${view.before ? ticks(view.before, ' data-tick="old"') + ticks(range, ' data-tick="new"') : ticks(range)}</div>${html}${
    note ? `<p class="te-tape-peaks-note" data-role="te-peak-note" title="${escapeHTML(note)}">${escapeHTML(note)}</p>` : ''}
    <div class="te-tape-overlay"><i class="te-tape-now" data-tip="${review("now")}"></i>
    ${view.plate ? `<span class="te-tape-plate te-tape-ruler-plate" aria-hidden="true">${escapeHTML(view.plate)}${view.more ? '<i class="te-tape-more">›</i>' : ''}</span>` : ''}
    <i class="te-tape-cursor" data-role="tape-handle" hidden></i><output class="te-tape-tip" role="tooltip" hidden></output><output class="te-tape-help" hidden></output></div></div>`;
}
