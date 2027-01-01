// SPDX-License-Identifier: MIT
import { withQuotaDisplay } from './quota-display-fixture.mjs';
import { after, scene, sub, win } from './quota-states-fixture.mjs';

/** #4205: one engine response for both views. The engine supplies each verdict and both history summaries. */
export function quotaCapture(clock) {
  const at = minutes => after(minutes, clock);
  const five = at(120), week = at(3 * 1440), runsOutAt = at(3 * 1440 - 18 * 60);
  const observed = at(-1);
  const plans = [
    sub('codex', { observed, windows: [win('five', { left: 60, reset: five }), win('week', { left: 52, reset: week })] }),
    sub('claude', { observed, windows: [win('five', { left: 0, full: true, reset: five })] }),
    sub('cursor', { observed, windows: [win('week', { reset: week })] }),
    sub('gemini', { observed, windows: [win('week', { reset: week })] }),
  ];
  const { data } = scene(plans, { now: clock, history: true, forecasts: { codex: { five: null, week: runsOutAt },
    cursor: { week: null } } });
  data.projection.forecasts = data.details.forecasts;
  const day = offset => {
    const date = new Date(clock);
    date.setDate(date.getDate() + offset);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };
  data.calculatedOn = day(0);
  const result = withQuotaDisplay(data);
  const [codex, claude, cursor, gemini] = result.projection.rows.map(row => row.accounts[0].quotaDisplay[0]);
  const lasts = { state: 'lasts', windowId: 'week', returnsAt: week };
  const unknown = { state: 'cannot_tell', reason: 'too_few_readings' };
  codex.conclusion = { state: 'runs_out', windowId: 'week', returnsAt: week, runsOutAt, span: { count: 18, unit: 'hours' } };
  codex.windows[0].conclusion = { state: 'lasts', windowId: 'five', returnsAt: five };
  codex.windows[1].conclusion = codex.conclusion;
  claude.windows[0].conclusion = claude.conclusion = { state: 'used_up', windowId: 'five', returnsAt: five, payAsYouGo: true };
  cursor.windows[0].conclusion = cursor.conclusion = lasts;
  gemini.windows[0].conclusion = gemini.conclusion = unknown;

  // The Deck freezes the local clock at 10:00, so the late reading is always at 09:10.
  const subscriptionRef = plans[0].ref;
  const since = new Date(result.calculatedOn + 'T09:10:00').toISOString();
  result.history.quotaDays = [{ subscriptionRef, kind: 'weekly', windowId: 'week', usedPercent: 48, days: [
    { day: day(-3), state: 'complete', usedPercent: 6 },
    { day: day(-2), state: 'complete', usedPercent: 21 },
    { day: day(-1), state: 'complete', usedPercent: 9 },
    { day: day(0), state: 'since', since, today: true, usedPercent: 12 },
  ] }];
  result.history.cycles = [{ subscriptionRef, kind: 'weekly', attribution: 'source',
    pastQuotaWeeks: { state: 'some_ran_out', counted: 8, ranOut: 3, lasted: 5, averageLeft: 35 },
    cycles: [65, 100, 65, 65, 100, 65, 100, 65].map((points, index) => ({
      startedAt: at((3 - (9 - index) * 7) * 1440), resetsAt: at((3 - (8 - index) * 7) * 1440),
      points, hadDrop: false, spent: [],
    })),
  }];
  return result;
}
