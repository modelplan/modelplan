// SPDX-License-Identifier: MIT
import { summaryReadersOff } from '../../generated/catalogue.js';
import { quotaNoLimit } from '../../generated/catalogue.js';
import { usageOnly } from './quota.js';
import { teCommonWords, teRangeNames } from '../strings/te/common.js';
import { teEdgeWords, teForecastLead, teForecastWindow, teGapSpan, teGlanceConclusion, teMomentWords, teOverageReset, tePayAsYouGo, teQuotaWords, teReturnWindow, teTapeLegend, teTapeWords, teWindowWord, teQuotaNoun, teSelectedQuotaHeading } from '../strings/te/quota.js';
import { confirmedReset, isTapeEstimate, keptAfterFailure, quotaEvents, tapeConclusion } from './events.js';
import { expiredHeading, tapeEventMark } from './quota-events.js';
import { consentPanel } from './quota-consent.js';
import { projectFailure } from './quota-failure.js';
import { planWide, PAGE_SIZE, type QuotaRow, type QuotaWindow } from './quota.js';
import { gapCoverage, gapStart, meteredAt } from './quota-preview.js';
import { projectTape, readEmpty, tapeEventTime, tapeNoteText, type Moment, type MomentFact, type TapeView } from './tape.js';
import type { QuotaDisplayContext, QuotaContext } from './quota-context.js';
import type { DisplayFacts } from './pages.js';

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const previewAt = (c: QuotaDisplayContext, now: number) => c.tapeOffset ? now + c.readingOffset : null;

export function payAsYouGo(c: QuotaDisplayContext, row: QuotaRow, now: number) {
  return meteredAt(row, now, previewAt(c, now));
}
/** A name in the availability line, marked（按量）when it is billed per use. */
export function availableName(c: QuotaDisplayContext, row: QuotaRow, now: number) {
  const name = c.local(row.row.name);
  return payAsYouGo(c, row, now) ? tePayAsYouGo(c.appearance.locale, name) : name;
}

/** The gap page's second line (TS §13): the first line that holds. Facts only; it never says which one to use first (D756). */
function gapCover(c: QuotaDisplayContext, row: QuotaRow, window: QuotaWindow, start: number, now: number) {
  const words = teEdgeWords[c.appearance.locale];
  const { ordered, unknown } = gapCoverage(c.rows, row, window, start, now, previewAt(c, now));
  if (ordered.length) return words.through + ordered.map(other => availableName(c, other, now)).join(c.text('listSeparator')) + words.atPace;
  return unknown ? words.unknownCover : words.nobodyCovers;
}

function gapDetails(c: QuotaDisplayContext, now: number, visible: QuotaRow[], selected: QuotaRow | undefined) {
  const row = c.rows.find(item => item.id === c.gap?.row);
  const window = row?.windows.find(item => item.wire.id === c.gap?.window);
  if (!row || !window) return;
  const start = gapStart(window, row, now);
  if (start === null) return;
  const locale = c.appearance.locale, words = teEdgeWords[locale], duration = window.reset - now;
  const position = 100 * (start - now) / duration;
  const cover = gapCover(c, row, window, start, now);
  if (window.remaining === 0 && c.hasDelivery) {
    const label = c.local(window.wire.label);
    const parts = { name: c.local(row.row.name), window: teQuotaNoun(locale, label, true), reset: tapeEventTime(locale, window.reset, now).text };
    const caption = words.exhausted.replace(/\{(name|window|reset)\}/g, (_, key: keyof typeof parts) => parts[key]);
    return { kind: 'exhausted', caption, cover, gap: words.gap + ' ' + c.since((window.reset - now) / 60_000),
      tape: projectTape(c.pages.tape, visible, selected, now, c.range, locale, c.local, { row, window }) } as const;
  }
  const word = teWindowWord(locale, window.wire);
  const sentence = words.projectedGap.replace(/\{(name|window|span)\}/g, (_, key: 'name' | 'window' | 'span') => key === 'name' ? c.local(row.row.name) :
    key === 'window' ? teQuotaNoun(locale, word) :
      teGapSpan(c.appearance.locale, window.reset - start));
  return { kind: 'projected', caption: sentence, cover, position, gap: words.gap,
    expected: words.expected + ' · ' + tapeEventTime(locale, start, now, true).text,
    recovery: teTapeWords[locale].tapeRecovery + ' · ' + tapeEventTime(locale, window.reset, now).text } as const;
}

export function readersOffMessage(c: QuotaContext, pages: DisplayFacts) {
  if (c.rows.length) return undefined;
  const { locale } = c.appearance;
  const summary = pages.summary;
  if (summary?.state === 'readers_off') return summary.sentence(locale) ?? c.local(summary.text);
  return c.readersOff ? summaryReadersOff(locale) : undefined;
}

/** #4237: the fact of a chosen moment that is no event: used up, else expected to have run out, else peak hours; a limit
 *  of the whole plan before one of a single model. The strip wrote the facts down from its own bands. An overflowing line
 *  takes `compact`, then `tight`, which still says the time of a used-up or expected line. A plan-wide window's name is
 *  left out of both. A model's own (`model`) stays in every form, or the line would say the whole subscription is used up.
 *  A peak keeps its hours while the other parts can make them room (`hourless` without them). The order in which the parts
 *  of the line go is fitQuotaConclusion's. */
function momentLine(c: QuotaDisplayContext, facts: readonly MomentFact[], selected: QuotaRow | undefined, now: number) {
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


export function projectConclusion(c: QuotaDisplayContext, selected: QuotaRow | undefined, visible: QuotaRow[],
    now: number, waiting: boolean, view: TapeView) {
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.preview && key && !c.holdingDial) return { kind: 'comparison', key } as const;
  if (selected?.consent || waiting || c.scope.startsWith('consent:')) return { kind: 'consent', panel: consentPanel(c) } as const;
  // #2592: a kept reading after a failed read gives its cause and offers the retry.
  if (selected && (selected.failed || keptAfterFailure(selected))) return { kind: 'failure', failure: projectFailure(c, selected, now) } as const;
  const locale = c.appearance.locale, edge = teEdgeWords[locale];
  const subscriptions = teCommonWords[locale].subscriptions;
  const message = (role: string, title: string, note = '', button: string = subscriptions) =>
    ({ kind: 'message', role, title, note, button } as const);
  const readersOff = readersOffMessage(c, c.pages);
  if (readersOff) return message('', readersOff);
  if (!c.rows.length) {
    const hidden = c.pages.hidden(c.detected);
    if (hidden === 'all') return message('te-all-hidden', edge.allHidden, edge.allHiddenNote);
    if (c.engineBusy) return message('te-engine-busy', edge.busy, edge.busyNote, '');
    if (hidden) return message('te-some-hidden', edge.noQuota, edge.someHiddenNote);
    if (c.pages.connected()) return message('te-no-quota', edge.noQuota);
    return c.screenPage === 3 ? message('', edge.noSubscriptions, edge.empty) : { kind: 'empty' } as const;
  }
  const gap = c.gap && !c.tapeOffset ? gapDetails(c, now, visible, selected) : undefined;
  if (gap) return gap;
  const scope = c.rows.find(row => row.id === c.scope);
  const list = quotaEvents({ model: c.pages }, scope ? [scope] : c.rows, now).ordered;
  const { next, unreadable, old, headline, notice, named, event: upcoming, unavailable } =
    tapeConclusion(list, c.rows, selected, now, c.tapeOffset);
  const words = teQuotaWords[locale], events = teGlanceConclusion[locale];
  const reset = !c.tapeOffset && !unreadable && !notice && !headline && (!upcoming || upcoming.kind === 'reset')
    ? confirmedReset(c.pages.tape, selected ? [selected] : c.rows, now) : undefined;
  const event = reset ? undefined : upcoming;
  const noticeHeading = notice && (named ? expiredHeading(c, old) : c.local(selected ? teSelectedQuotaHeading(notice.heading) : notice.heading));
  const noLimit = (scope ? [scope] : c.rows).every(usageOnly);
  const fallback = noLimit ? quotaNoLimit(locale) : noticeHeading ?? (unreadable ? words.unreadNow : headline ? c.local(headline.text) :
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
  const stamp = c.stamp;
  // The strip writes down what its bands hold at the chosen moment (#4237).
  const moment: Moment | undefined = c.tapeOffset ? { at: now + c.tapeOffset, facts: [] } : undefined;
  const strip = c.hasDelivery ? projectTape(c.pages.tape, visible, selected, now, c.range, locale, c.local, undefined,
    { ...view, members: c.rows, strip: true, plate: stamp, moment }) : undefined;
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
  const member = state?.row ?? reset?.row ?? (eventText ? event?.row : undefined);
  const eventLine = event && eventText ? {
    mark: tapeEventMark(event.kind), pace, text: eventText, compact: compact && lead(compact), tight: tight && lead(tight),
    estimate: isTapeEstimate(event), forecast: event.kind === 'forecast', announced: event.kind === 'announced',
    shorter: event.kind === 'announced' && c.tapeOffset ? { unpaged: events.announcedShort(''), brief: events.announcedBrief } : undefined,
  } : undefined;
  return { kind: 'tape', strip, title, heading, stamp, preview, state, event: eventLine, factName: selected ? '' : factName,
    member: !selected && member ? member.id : undefined, spoken: stamp && fullEvent,
    clock: state ? c.shortTime(now + c.plateOffset) : '', count: named && heading === noticeHeading ? events.expiredCount(old.length) : '',
    more: note || (!stamp && !event ? noticeDetail : ''), note: !!note,
    shape: note || stamp ? '' : event?.kind === 'forecast' ? ' te-run-out-conclusion' : noticeDetail && !event ? ' te-notice-conclusion' : '',
    back: stamp ? words.backToNow : '', previous: words.previousEvent, following: words.nextEvent, hasNext: !!next } as const;
}

export type Conclusion = ReturnType<typeof projectConclusion>;
