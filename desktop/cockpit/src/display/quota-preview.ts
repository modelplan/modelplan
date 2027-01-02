// SPDX-License-Identifier: MIT
import { projectedRemaining } from './events.js';
import { usageOnly } from './quota.js';
import { lapsesAt, planSlot, planWide, quotaCells, type QuotaRow, type QuotaWindow } from './quota.js';

// Preview entries are relative to the original reading, independent of its freshness timeline.
export function previewConclusion(row: QuotaRow, instant: number) {
  return row.preview?.filter(entry => Date.parse(entry.from) <= instant).at(-1)?.conclusion ?? row.initialConclusion;
}

/** A null preview keeps the engine verdict. Only a scrubbed moment projects the readings forward. */
export function meteredAt(row: QuotaRow, now: number, preview: number | null) {
  if (preview === null || row.account?.kind === 'api') return row.display.payAsYouGo;
  return row.windows.some(window => planWide(window) && window.full && (projectedRemaining(window, preview, now) ?? 0) <= 0);
}

export function availableAt(rows: readonly QuotaRow[], now: number, preview: number | null) {
  const metered = (row: QuotaRow) => meteredAt(row, now, preview);
  return rows.filter(row => {
    if (preview === null || row.account?.kind === 'api') return row.display.available;
    const windows = row.windows.filter(window => planWide(window) && window.remaining !== null);
    return row.display.readingUsable && windows.length > 0 &&
      windows.every(window => window.full || projectedRemaining(window, preview, now)! > 0);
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

export function gapCoverage(rows: readonly QuotaRow[], row: QuotaRow, window: QuotaWindow, start: number,
  now: number, preview: number | null) {
  const covering: QuotaRow[] = [];
  let unknown = false;
  for (const other of rows) {
    if (other === row || other.consent || other.account?.kind === 'api' || usageOnly(other)) continue;
    // An uncapped amount has no share to last through a gap, and says nothing against the allowances beside it.
    const windows = other.windows.filter(window => planWide(window) && window.wire.usedCredits == null);
    if (!other.display.readingUsable || windows.length === 0) { unknown = true; continue; }
    const coverage = windows.map(candidate => lastsThrough(candidate, start, window.reset));
    if (coverage.includes(false)) continue;
    // A shorter window may reset before or during the gap when another plan window of the subscription reaches the gap's end.
    if (coverage.includes(null) || !coverage.includes(true)) unknown = true;
    else covering.push(other);
  }
  // Subscription order (the number keys); pay-as-you-go ones last.
  const ordered = covering.sort((a, b) => Number(meteredAt(a, now, preview)) - Number(meteredAt(b, now, preview)));
  return { ordered, unknown };
}

export function detailWindows(row: QuotaRow) {
  // The order of Quota All's columns (#3016): 5 hours, then the week, then the rest.
  const rank = (window: QuotaWindow) => planWide(window) && window.wire.durationSeconds === 18_000 ? 0 :
    planWide(window) && window.wire.role === 'weekly' ? 1 : 2;
  return [...row.windows].sort((a, b) => rank(a) - rank(b));
}

export function overviewSlots(row: QuotaRow, now: number, instant: number, showUsage: boolean) {
  const { fields, tightest } = quotaCells(row);
  const at = row.stale ? now : instant;
  const readings = showUsage && !row.consent ? row.windows.flatMap(window => {
    const remaining = projectedRemaining(window, window.stale ? now : at, now);
    return remaining === null || lapsesAt(window) <= instant ? [] : [{ window, remaining }];
  }) : [];
  const extra = readings.filter(({ window, remaining }) => !planWide(window) &&
    ((remaining === 0 && !window.full) || readings.every(other => other.window === window || remaining < other.remaining)))
    .sort((a, b) => a.remaining - b.remaining)[0]?.window;
  const slots = fields.map((window, index) => {
    const shown = planSlot(row, window, index);
    return shown === window && window === extra && window && !planWide(window) ? undefined : shown;
  });
  return { slots, tightest, extra };
}
