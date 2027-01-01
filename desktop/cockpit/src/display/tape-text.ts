// SPDX-License-Identifier: MIT
import { teEdgeWords, teEventMonthDay, teGlanceConclusion, teTapeWords, teTapeLegend, teShortWindow } from '../strings/te/quota.js';
import { teCopy } from '../strings/te/common.js';
import { sharedKeySuffix } from './member-labels.js';
import { HOUR, type TapeInputs, type TapeLabel } from './events.js';
import { dayOffset } from '../calendar-time.js';
import type { CockpitRange } from '../range.js';
import { providerCatalogue } from '../../generated/providers.js';
import { lastReadFailed, planWide, returnsWithinQuota, type QuotaRow } from './quota.js';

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
  const day = Math.abs(days) <= 6 ? date.toLocaleDateString(locale, { weekday }) :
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

type Locale = keyof typeof teCopy;
export function tapeLanes(inputs: TapeInputs, rows: QuotaRow[], selected: QuotaRow | undefined, now: number,
    range: CockpitRange, locale: Locale, local: (name: TapeLabel) => string, members: readonly QuotaRow[] = rows) {
  const month = range === '30d';
  const words = teTapeWords[locale], legend = teTapeLegend[locale];
  const eventStamp = (at: number) => tapeEventTime(locale, at, now).text;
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
  const laneNames = lanes.map(lane => local(lane.name));
  const projected = lanes.map(({ row, name, windows: laneWindows }, index) => {
    // #2988: one pool's two periods share its name in the rows; their strips say the period too.
    const plain = laneNames[index]!, seconds = selected && selectedWindows ? laneWindows[0]?.wire.durationSeconds : null;
    const twins = !selected && row.account?.plan.name
      ? rows.filter(other => other !== row && other.row.id === row.row.id && other.account)
      : [];
    const plan = twins.length && row.account?.plan.name ? local(row.account.plan.name) : '';
    const suffix = selected ? '' : sharedKeySuffix(members, row, local);
    const label = (plan ? plain + ' ' + plan : seconds && laneNames.filter(other => other === plain).length > 1 ? plain + ' ' + teShortWindow(locale, seconds) : plain) + suffix;
    const rules = inputs.peaks.filter(peak => peak.rowId === row.row.id);
    const missingRules = row.row.id === zcodeRowID && row.account && !row.consent && !rules.length;
    // Appended to what the line above the strip shows on pointing at this lane.
    const unknown = missingRules ? ' · ' + teTapeLegend[locale].peakMissing : '';
    const tag = plan ? planTag(plan, twins.flatMap(other => other.account?.plan.name ? [local(other.account.plan.name)] : [])) + suffix : '';
    const bandTip = (kind: 'available' | 'metered' | 'empty-rail' | 'forecast') => label + ' · ' + legend[kind] + unknown;
    const resetTip = (at: number, measured = true) =>
      label + ' · ' + (measured ? words.tapeRecovery : words.tapeProjectedRecovery) + ' ' + eventStamp(at);
    const notice = ({ at, official, observed, dateOnly }: { at: number; official?: string; observed: boolean; dateOnly: boolean }) => {
      const source = observed ? 'tapeObserved' : official ? 'tapeOfficial' : 'tapePublication';
      const stamp = tapeEventTime(locale, at, now, false, dateOnly).text;
      const detail = label + ' · ' + stamp + ' · ' + words.tapeReset + ' · ' + words[source] + (official ? ' · ' + official : '');
      const note: TapeNote = { label: name, source, url: official };
      return { detail, note };
    };
    return {
      row, laneWindows, rules, plain, label, plan, tag, bandTip, resetTip, notice,
      failedRead: readFailed(row), missingRules: !!missingRules, missing: missingRules ? local(row.row.name) + unknown : '',
      spoken: label + unknown,
      unread: label + ' · ' + teCopy[locale].cannotRead + unknown,
      retained: label + ' · ' + words.tapeNoReading + unknown,
      gap: label + ' · ' + teEdgeWords[locale].gap,
      recovery: (at: number) => at === returnsWithinQuota(row, now) ?
        label + ' · ' + teGlanceConclusion[locale].overage(eventStamp(at)) : resetTip(at),
      peak: (tentative: boolean, hours: string) => label + ' · ' + (tentative ? legend.peakTentative : legend.peak) +
        (selected ? ' · ' + hours : ''),
    };
  });
  return { lanes: projected, noMonthlyWindows: month && selected && !selectedWindows?.length };
}

export function peakTimes(inputs: TapeInputs, selected: QuotaRow | undefined, now: number, end: number, locale: Locale, moment?: number) {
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
    teTapeLegend[locale].peakFrom(moment !== undefined && sameDay(peak.startsAt, new Date(moment).toISOString()) ?
      clockTime(peak.startsAt) : onItsDay(peak.startsAt)) : Date.parse(peak.endsAt) - Date.parse(peak.startsAt) < DAY ?
    clockHours(peak) : onItsDay(peak.startsAt) + '–' + onItsDay(peak.endsAt);
  return { peakHours, onePeakHours };
}
