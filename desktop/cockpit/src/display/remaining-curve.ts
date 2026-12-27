// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../../generated/wire.js';
import { readingCurrent, type QuotaRow } from './quota.js';
import { usageSourceBindings } from './usage-data.js';

const gap = 20 * 60_000;

// An hourly bucket records activity somewhere in that hour. It doesn't
// identify the session that spent a point, or imply continuous work.
function localHours(data: WireCockpitData | undefined, row: QuotaRow, start: number, now: number) {
  if (data?.history?.coverage !== 'local-history') return;
  const { owner } = usageSourceBindings(data, [row]);
  if (!data.history.subscriptions.some(s => s.sources.some(b => owner(b.source) === row.id))) return;
  const starts = new Set<number>();
  for (const bucket of data.history.hourly) {
    if (bucket.origin !== 'live' || owner(bucket.source) !== row.id) continue;
    const at = Date.parse(bucket.at);
    if (at >= start && at < now) starts.add(at);
  }
  return [...starts].sort((a, b) => a - b);
}

/** Only the selected subscription's live verdict can name a curve. Never carry a choice
 * or a forecast across a reset, or match an unverified reading by its plan label. */
export function remainingCurve(data: WireCockpitData | undefined, row: QuotaRow, now: number, choice?: string, cycle?: number) {
  const ref = row.account?.subscriptionRef;
  if (!ref || ref !== row.id || !readingCurrent(row)) return;
  const matches = (item: { source: string; subscriptionRef: string }) =>
    item.source === row.row.id && item.subscriptionRef === ref;
  const curves = data?.history?.remainingCurves?.filter(matches) ?? [];
  const choices = row.windows.flatMap(window => {
    const { reset, wire } = window;
    const start = reset - (wire.durationSeconds ?? 0) * 1000;
    if (window.remaining === null || window.stale || !(start <= now && now < reset)) return [];
    const series = curves.find(c => c.windowId === wire.id && Date.parse(c.resetsAt) === reset);
    const points = series?.points.filter(p => start <= p.at * 1000 && p.at * 1000 <= now);
    return points?.length ? [{ window, start, points }] : [];
  });
  const selected = choices.find(c => c.window.wire.id === choice) ??
    choices.find(c => c.window.wire.id === row.display.limitingWindowId) ?? choices[0];
  if (!selected) return;
  const { window } = selected;
  const { wire } = window;
  const length = window.reset - selected.start;
  const earlier = curves.flatMap(c => {
    const reset = Date.parse(c.resetsAt);
    if (c.windowId !== wire.id || !(reset <= now)) return [];
    const points = c.points.filter(p => reset - length <= p.at * 1000 && p.at * 1000 <= reset);
    return points.length ? [{ reset, points }] : [];
  }).sort((a, b) => b.reset - a.reset);
  const index = choice === wire.id ? earlier.findIndex(c => c.reset === cycle) : -1;
  const past = earlier[index];
  const reset = past?.reset ?? window.reset;
  const start = reset - length;
  const points = past?.points ?? selected.points;
  const runOut = past ? null : window.runOut;
  const forecast = past ? undefined : data?.details?.forecasts?.find(f => matches(f) && f.windowId === wire.id &&
    wire.observedAt && f.observedAt === wire.observedAt);
  const rest = runOut || forecast?.runsOutAt ? undefined : forecast?.projectedRemainingPercent;
  const x = (at: number) => Math.round(10000 * (at - start) / (reset - start)) / 100;
  let unknown = 0;
  let hasGap = false;
  const samples = points.map(({ at, remaining, breakBefore }, i) => {
    const prev = points[i - 1];
    const interrupted = !prev || breakBefore || remaining > prev.remaining;
    const missed = !interrupted && (at - prev.at) * 1000 > gap;
    if (missed) {
      hasGap = true;
      unknown += prev.remaining - remaining;
    }
    return { x: x(at * 1000), remaining, at: at * 1000, move: interrupted || missed };
  });
  const end = runOut && now < runOut && runOut < reset ? { x: x(runOut), remaining: 0 } :
    rest != null ? { x: 100, remaining: Math.round(rest) } : undefined;
  return {
    previous: earlier[index + 1]?.reset,
    next: past ? earlier[index - 1]?.reset ?? 0 : undefined,
    pastReset: past?.reset,
    activity: past ? undefined : localHours(data, row, start, now)?.map(at => ({
      from: x(at), to: x(Math.min(at + 3600_000, now)),
    })),
    windows: choices.map(({ window: { wire } }) => ({ id: wire.id, label: wire.label })),
    id: wire.id, label: wire.label, now: past ? 100 : x(now), samples, unknown, hasGap, rest, runOut, end,
    joinForecast: !!end && now - samples.at(-1)!.at <= gap,
  };
}
