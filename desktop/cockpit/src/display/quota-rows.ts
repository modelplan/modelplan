// SPDX-License-Identifier: MIT
import { providerMarkFile } from '../provider-marks.js';
import { dayOffset } from '../calendar-time.js';
import { moneyText } from '../prototype-data-adapter.js';
import { teRangeNames } from '../strings/te/common.js';
import { teUsageWords } from '../strings/te/usage.js';
import { sameLocalDay } from './usage.js';

import { teEdgeWords, teExpiryText, teHomeQuotaWords, teLongColumn, teMCPRemaining, teMomentWords, teOverageReset, teQuotaWords, teReserveText, teResetText, teRunsOutAt, teShortReserveText, teTapeWords, teWindowPeriod, teSpelledDuration, teGlanceWords } from '../strings/te/quota.js';
import { keptAfterFailure, projectedRemaining } from './events.js';
import { observation } from './observation.js';
import { expiredStatus, sharedKeySuffix } from './quota-events.js';
import { columnCells, columnRead, displayedWindow, lapsesAt, longColumn, monthlyQuota, PAGE_SIZE, planWide, type QuotaRow, type QuotaWindow } from './quota.js';
import { previewConclusion, detailWindows, gapStart, overviewSlots } from './quota-preview.js';
import { quotaCreditUsed, quotaCreditsUsed, quotaLessThanOne, quotaMonthlyUsage, quotaMonthlyUsageOne, quotaNoLimit } from '../../generated/catalogue.js';
import { quotaWindowName, usageOnly } from './quota.js';
import { readEmpty, tapeEventTime } from './tape.js';
import type { QuotaDisplayContext } from './quota-context.js';
import { projectQuotaHistory } from './quota-history.js';
import { quotaVerdict } from './quota-verdict.js';
import * as words from '../../generated/catalogue.js';

import { consentLocations } from './quota-consent.js';

const observe = (c: QuotaDisplayContext, row: QuotaRow, now: number, narrow = false) =>
  observation(c.appearance.locale, row, now, narrow, c);
const percent = (value: number) => Math.max(0, Math.min(100, value));

/** A sentence's first letter; Chinese has no capitals. */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** ZCode's MCP calls left (#3028), only while the reading beside them is the observed one: after the reset, or in a preview
 *  that projects another allowance, the row keeps its plain name. */
function callsLeft(c: QuotaDisplayContext, window: QuotaWindow, row: QuotaRow, now: number): string | undefined {
  const { limitKey, mcpRemaining } = window.wire;
  if (limitKey !== 'mcp' || mcpRemaining == null || window.remaining === null) return undefined;
  const at = now + c.readingOffset;
  if (window.reset <= at || projectedRemaining(window, row.stale || window.stale ? now : at, now) !== window.remaining) return undefined;
  return teMCPRemaining(c.appearance.locale, mcpRemaining);
}

export function projectValue(c: QuotaDisplayContext, window: QuotaWindow | undefined, row: QuotaRow, now: number,
    showLabel: boolean | string, emphasized: boolean, compactWindow = '', narrow = false) {
  if (!window || window.remaining === null) return undefined;
  // A one-time grant ends at its expiry and never resets: a scrubbed moment past it shows no quota.
  const expiry = lapsesAt(window) - now - (row.display.conclusion && planWide(window) ? 0 : c.readingOffset);
  if (expiry <= 0) return undefined;
  const stale = row.stale || window.stale;
  const keptWindow = window.stale && !row.stale;
  // #2914: the failed subscription's page keeps the reading and its bar. The cause below gives the only time, the last good read.
  const failedDetail = c.scope === row.id && (row.failed || keptAfterFailure(row));
  const remaining = row.display.conclusion ? window.remaining :
    projectedRemaining(window, stale ? now : now + c.readingOffset, now)!;
  // #3229: only the number follows the basis. The bar shows quota left and the tick shows time left.
  const amount = c.showUsed ? 100 - remaining : remaining;
  // #4311: a row the line only calls likely used up says so in the line's own words, under either basis.
  const likely = !window.full && remaining === 0 && !readEmpty(window);
  // A window the engine calls full may run over (AUD-07), so it is never written as used up.
  const number = likely ? capital(teMomentWords[c.appearance.locale].expectedShort('')) :
    !window.full && !c.showUsed && remaining === 0 ? c.text('used') : String(Math.round(amount));
  const until = window.reset - now - c.readingOffset;
  // A window that has reset by the preview's instant has no countdown, whatever time the plate shows.
  const left = window.reset - now - c.countdownOffset;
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
  // All gives the countdown alone. A single subscription names the reset.
  const verb = row.id === c.scope;
  const sentence = overage && (reset || failedDetail) && !row.display.conclusion ? teOverageReset(c.appearance.locale, reset, narrow, verb) :
    !reset ? '' :
    verb ? (remaining === 0 ? words.quotaReturn : words.quotaReset)(c.appearance.locale, { time: reset }) :
    words.quotaCountdown(c.appearance.locale, { time: reset });
  const description = monthPrefix ? sentence.replace(/^(In|Resets) /, word => word.toLowerCase()) : sentence;
  const labels = teQuotaWords[c.appearance.locale];
  const unknownWords = monthPrefix ? labels.unknownAfterLabel : labels.unknownReset;
  // Beside a window label the longer sentence cuts the label, so that line keeps the shorter words.
  const besideLabel = monthPrefix ? labels.unknownAfterLabel : labels.unknownBesideLabel;
  // A line in a narrow column says itself in full on pointing.
  const whole = (text: string) => narrow ? text : '';
  const joined = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  // #4237: with its verb the billed line can outgrow a narrow column. Then the verb goes and the words at rest stay: the
  // row reads 0%, so it keeps saying that it is billed and not blocked.
  const atRest = () => !narrow || !verb || !reset ? undefined :
    { whole: joined(label, description), bare: joined(label, teOverageReset(c.appearance.locale, reset, true)) };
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
    joined(label, labels.noNewReading, keptCount ? readWords() : '');
  const unknownReset = !Number.isFinite(window.reset);
  const unit = /^\d+$/.test(number) ? '%' : '';
  const single = row.id === c.scope;
  const figure = number + unit;
  const fullFigure = unit && single ? (c.showUsed ? words.quotaDeckUsed : words.quotaDeckLeft)(c.appearance.locale, { figure }) : figure;
  const basis = single ? fullFigure.replace(figure, '').trim() : c.showUsed && unit ? labels.usedPercent : '';
  const prefix = single && c.appearance.locale === 'zh-CN' ? basis : '';
  const gap = !c.tapeOffset && gapStart(window, row, now) !== null;
  const recoveredOverage = !row.stale && window.full && window.remaining === 0 && remaining === 100;
  const detail = (() => {
    if (failedDetail) return overage ? { kind: 'overage', text: description } as const : undefined;
    if (keptWindow) return { kind: 'kept', title: whole(keptLine), text: keptLine } as const;
    if (expiry < Infinity) return { kind: 'expiry', label,
      text: teExpiryText(c.appearance.locale, c.since((lapsesAt(window) - now - c.countdownOffset) / 60_000)) } as const;
    if (unknownReset) return { kind: 'unknown', label, text: label ? besideLabel : unknownWords,
      title: label ? joined(label, besideLabel) : whole(unknownWords) } as const;
    if (label && description && !overage) {
      const title = label + ' · ' + teResetText(c.appearance.locale, reset, remaining === 0, verb);
      const compact = reset === waiting ? '' : teResetText(c.appearance.locale, waiting, verb && remaining === 0, verb);
      return { kind: 'reset', label, title, text: description, compact } as const;
    }
    if (!label && !description) return undefined;
    if (verb && !label && !overage && reset && window.wire.role === 'monthly' && reset === waiting) {
      return { kind: 'line', text: description, overage, title: description } as const;
    }
    if (verb && !label && !overage && reset !== waiting) {
      // A long monthly countdown can outgrow the cell. Keep its verb and both units.
      const bare = (remaining === 0 ? words.quotaReturn : words.quotaReset)(c.appearance.locale, { time: waiting });
      return { kind: 'line', text: description, overage, title: description, forms: { whole: description, bare } } as const;
    }
    const title = overage && narrow ? teOverageReset(c.appearance.locale, reset, false, verb) : '';
    return { kind: 'line', text: joined(label, description), overage, title, forms: overage ? atRest() : undefined } as const;
  })();
  const id = window.wire.id;
  const preview = c.tapeOffset && previewConclusion(row, now + c.readingOffset);
  return { id, owner: row.id, number, unit, prefix, basis: prefix ? '' : basis, compactWindow, remaining, reset: window.reset, needle, detail,
    current: !stale && !row.failed ? Math.round(amount) : undefined,
    secondary: stale || !(emphasized || recoveredOverage), muted: keptWindow, warning: c.tapeOffset ? !!preview && preview.state === 'runs_out' && preview.windowId === id : !!window.runOut,
    gap: gap ? { pressed: c.gap?.row === row.id && c.gap.window === id,
      label: teEdgeWords[c.appearance.locale].inspect + ' · ' + c.local(row.row.name) + ' · ' + c.local(window.wire.label) + ' · ' + (single ? fullFigure : figure + (basis ? ' ' + basis : '')) } : undefined };
}

export type Reading = ReturnType<typeof projectValue>;

/** Q15: used share minus elapsed share. More than 5 points above is "above even pace", more than 5 below is "below"; within 5 nothing. */
const PACE_MARGIN = 5;

export function quotaPace(c: QuotaDisplayContext, window: QuotaWindow, row: QuotaRow, now: number, basis = true) {
  if (row.stale || window.stale || window.full) return '';
  const remaining = projectedRemaining(window, now + c.readingOffset, now);
  const until = window.reset - now - c.readingOffset;
  const duration = (window.wire.durationSeconds ?? 0) * 1000;
  if (remaining === null || !(until > 0 && until <= duration)) return '';
  const labels = teQuotaWords[c.appearance.locale];
  // #4311: only a window read as empty is waited for; one that is only forecast to be empty says so in its number.
  if (remaining === 0) return readEmpty(window) ? labels.waitForReset : '';
  // A trusted early run-out replaces the comparison with the one number the conclusion line also states.
  if (window.runOut && !c.tapeOffset) {
    const locale = c.appearance.locale;
    return teRunsOutAt(locale, tapeEventTime(locale, window.runOut, now, true), basis);
  }
  const difference = (100 - remaining) - 100 * (duration - until) / duration;
  return difference > PACE_MARGIN ? labels.fasterPace : difference < -PACE_MARGIN ? labels.slowerPace : '';
}

/** The note beside a window's reading: its pace, or why the number's place is empty (#2988). */
const windowNote = (c: QuotaDisplayContext, window: QuotaWindow, row: QuotaRow, now: number) =>
  window.remaining === null ? teTapeWords[c.appearance.locale].tapeNoReading : quotaPace(c, window, row, now);

type Reserve = QuotaRow['reserve'];

/** Q2, D943: a subscription that lost its last valid reading. The number place holds one inverted "?"; no "!", no bar, no time. */
const lostReading = (row: QuotaRow) => row.failed && !row.display.balance &&
  row.windows.every(window => window.remaining === null && window.wire.usedCredits == null);
export function quotaPlan(c: QuotaDisplayContext, row: QuotaRow, now: number) {
  const plan = row.account?.plan.name ? c.local(row.account.plan.name) : '';
  const billing = row.account?.kind === 'api' && !row.display.balance ? c.text('payAsYouGo') : '';
  return observe(c, row, now) || billing || plan;
}

function monthlyCredits(c: QuotaDisplayContext, window: QuotaWindow, now: number, overview = false) {
  const { usedCredits } = window.wire;
  if (usedCredits == null || window.reset <= now + c.readingOffset || Date.parse(window.wire.displayUntil ?? '') <= now) return '';
  const locale = c.appearance.locale;
  const minimum = 1;
  const amount = usedCredits > 0 && usedCredits < minimum ? quotaLessThanOne(locale, { amount: String(minimum) }) :
    new Intl.NumberFormat(locale, { maximumFractionDigits: usedCredits < 1000 ? 2 : 0 }).format(usedCredits);
  if (overview) return amount === '1' ? quotaMonthlyUsageOne(locale, { amount }) : quotaMonthlyUsage(locale, { amount });
  return amount === '1' ? quotaCreditUsed(locale, { amount }) : quotaCreditsUsed(locale, { amount });
}

export function projectWindow(c: QuotaDisplayContext, window: QuotaWindow, row: QuotaRow, now: number, emphasized: boolean) {
  const count = callsLeft(c, window, row, now);
  const label = c.local(window.wire.label);
  const credits = monthlyCredits(c, window, now);
  const verdict = quotaVerdict(c, row, now, window.wire.id);
  // An observed empty window on a legacy delivery is certain until its reset.
  // Only the engine's preview may speak for windows when it supplies a forecast.
  const observedEmpty = !row.initialConclusion && !row.preview?.length && readEmpty(window) && !window.full;
  const covered = !c.tapeOffset || verdict || observedEmpty;
  const fallback = covered && !(row.display.conclusion && planWide(window)) ? windowNote(c, window, row, now) : '';
  const pace = credits || (verdict?.text ?? fallback);
  const [note, basis = ''] = pace.split(/ ?[（(]/);
  return { name: count ?? quotaWindowName(window, c.appearance.locale),
    verdict, muted: !!(count || credits) && (row.stale || window.stale),
    period: window.wire.durationSeconds === 2592000 ? words.quotaMonthPeriod(c.appearance.locale) :
      teWindowPeriod(c.appearance.locale, window.wire.durationSeconds, verdict ? undefined : label), pace, note, basis: basis.replace(/[）)]$/, ''),
    reading: projectValue(c, window, row, now, false, emphasized) };
}

function apiSpend(c: QuotaDisplayContext, row: QuotaRow, now: number) {
  if (row.account?.kind !== 'api' || row.account.credits || row.display.balance || row.windows.length) return [];
  const locale = c.appearance.locale;
  const countedAt = c.pages.deliveredAt;
  const currentDay = sameLocalDay(new Date(now), new Date(countedAt));
  const money = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (['today', '7d'] as const).map(range => {
    const { values } = c.pages.homeUsage(c.rows, range, now, locale, currentDay, countedAt);
    const usd = values.get(row.id)?.usd;
    const date = !currentDay && range === '7d' && usd != null
      ? teUsageWords[locale].asOf.replace('{date}', new Date(countedAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' }))
      : '';
    return { range, label: teRangeNames[locale][range], amount: usd == null ? teUsageWords[locale].noRecord : '$' + money.format(usd),
      note: date || c.text('noReset'), title: c.text('payAsYouGo') + ' · ' + c.text('noReset') };
  });
}

function singleWindows(c: QuotaDisplayContext, row: QuotaRow, now: number, reserve: Reserve) {
  const words = teHomeQuotaWords[c.appearance.locale];
  const expiry = reserve?.expiries[0];
  const deadline = expiry ? words.reserveExpires.replace('{when}', c.since((expiry - now) / 60_000)) : '';
  const tightest = displayedWindow(row);
  const history = projectQuotaHistory(c, row);
  const windows = detailWindows(row).map(window => {
    const projected = projectWindow(c, window, row, now, window === tightest);
    const showWeeks = history.weeks?.windowId === window.wire.id && (!c.tapeOffset || projected.verdict);
    return { ...projected, weeks: showWeeks ? history.weeks : undefined };
  });
  const wallet = row.display.balance;
  const spend = apiSpend(c, row, now);
  return { windows, history, spend, label: words.windows,
    scrolls: windows.length + spend.length + Number(!!reserve) + Number(!!wallet) + Number(!!history.today) + Number(!!history.days) > 4,
    reserve: reserve && { label: words.reserve, count: reserve.count, unit: words.reserveUnit, deadline },
    balance: wallet && { label: c.local(wallet.label), amount: c.local(wallet.amount), read: c.local(wallet.read),
      billing: c.readingIndicator || !quotaPlan(c, row, now).includes(c.text('payAsYouGo')) ? c.text('payAsYouGo') : '' } };
}

export function projectQuotaRows(c: QuotaDisplayContext, selected: QuotaRow | undefined, visible: readonly QuotaRow[], now: number) {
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

    const brand = row.row.vendorKey && providerMarkFile(row.row.vendorKey) ? row.row.vendorKey : row.row.id;
    const summary = { id: row.id, name, brand, tool: row.row.id, status, compact: !selected ? compact : '',
      spare: shortReserve ? spare : '', stale: row.stale, linked: !selected && !row.consent, index: selected ? undefined : index };
    if (selected && lostReading(row)) return { ...summary, kind: 'lost' } as const;
    if (row.consent) return { ...summary, kind: 'consent', hint: c.text('consentHint'), locations: consentLocations(c, row.row.id) } as const;
    if (selected) return { ...summary, kind: 'single', detail: singleWindows(c, row, now, reserve) } as const;
    // F05: a PAYG row shows its verified wallet and never spend it cannot attribute.
    if (row.account?.kind === 'api' && row.account.credits) {
      // #4370: only engines without a timeline need the raw credits. A verdict without a balance has expired it.
      const wallet = row.display.balance;
      const lost = lostReading(row);
      const amount = wallet ? c.local(wallet.amount) : lost || row.account.quotaDisplay?.length ? null :
        moneyText(row.account.credits, c.appearance.locale);
      return { ...summary, kind: 'wallet', lost, amount, label: c.text('walletBalance'),
        billing: c.text('payAsYouGo'), reset: c.text('noReset') } as const;
    }
    const verdict = quotaVerdict(c, row, now);
    const { slots, extra, tightest } = overviewSlots(row, now, now + c.readingOffset, !row.display.conclusion && !row.stale && !row.failed);
    const creditWindow = row.windows.find(window => window.wire.usedCredits != null);
    const amount = creditWindow && monthlyCredits(c, creditWindow, now, true);
    const credits = amount && creditWindow ? { amount, muted: row.stale || creditWindow.stale,
      noLimit: usageOnly(row) ? quotaNoLimit(c.appearance.locale) : '' } : undefined;
    return { ...summary, kind: 'overview', lost: lostReading(row) || !!creditWindow && row.failed, credits,
      cells: slots.map((window, index) => projectValue(c, window, row, now, cellLabel(window, index), window === tightest,
        '', index === 1 || (!!slots[1] && slots[1].remaining !== null))),
      extra: extra ? projectValue(c, extra, row, now, true, !tightest || !slots.includes(tightest), '', true) : undefined,
      verdict } as const;
  });
}

export type QuotaLine = ReturnType<typeof projectQuotaRows>[number];

export function quotaLabels(c: QuotaDisplayContext, visible: readonly QuotaRow[]) {
  const locale = c.appearance.locale;
  return { short: columnRead(visible, 0, columnCells) ? c.text('fiveHours') : '',
    long: teLongColumn[locale][longColumn(visible, columnCells)],
    verdict: words.quotaQuestion(locale), title: words.quotaQuestionTitle(locale) };
}
